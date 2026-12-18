<?php

declare(strict_types=1);

namespace App\Services\GoogleMigration\Wgw;

use App\Dav\Server\WgwCalendarBackendFactory;
use App\Dav\Server\WgwCardBackend;
use App\Exceptions\ApiHttpException;
use App\Models\Addressbook;
use App\Models\CalendarInstance;
use App\Models\CalendarObject;
use App\Models\Card;
use App\Models\GoogleMigrationItem;
use App\Services\Calendars\CalendarEventRepository;
use App\Services\Calendars\CalendarRepository;
use App\Services\Contacts\AddressBookRepository;
use App\Services\Contacts\CardUid;
use App\Services\Contacts\ContactCardRepository;
use App\Services\Notes\NotebookRepository;
use App\Services\Notes\NoteRepository;
use App\Services\Tasks\TaskImportService;
use App\Services\Tasks\TaskListRepository;
use Illuminate\Support\Facades\DB;
use Ramsey\Uuid\Uuid;

/**
 * Write side for calendars, tasks, notes and contacts (#2930). Every write goes through the
 * per-user import services, never through Sabre DAV, so no invitation is ever sent.
 *
 * Each item is fingerprinted: a second pass skips an unchanged item and replaces a changed
 * one (delete through the storage backend, then import again).
 */
final class WgwCollectionWriter
{
    public const ALREADY = 'already_there';

    public const CREATED = 'created';

    public const REPLACED = 'replaced';

    private const NOTE_NAMESPACE = '1f3c3c56-8e3d-4c0e-9d3e-6a4f0b2d9c71';

    public function __construct(
        private readonly CalendarRepository $calendars,
        private readonly CalendarEventRepository $events,
        private readonly TaskListRepository $taskLists,
        private readonly TaskImportService $tasks,
        private readonly NotebookRepository $notebooks,
        private readonly NoteRepository $notes,
        private readonly AddressBookRepository $addressBooks,
        private readonly ContactCardRepository $cards,
        private readonly WgwCalendarBackendFactory $backends,
    ) {}

    /** Calendar id to import into; created once and reused. */
    public function ensureCalendar(string $username, string $wantedId, string $name, ?string $color): string
    {
        if ($this->calendars->findAccessibleCalendar($username, $wantedId) !== null) {
            return $wantedId;
        }
        $payload = ['id' => $wantedId, 'name' => $name];
        if ($color !== null && preg_match('/^#[0-9a-fA-F]{6}$/', $color) === 1) {
            $payload['color'] = $color;
        }

        return (string) $this->calendars->create($username, $payload)['id'];
    }

    public function ensureTaskList(string $username, string $wantedId, string $name): string
    {
        if ($this->taskLists->findAccessibleTaskList($username, $wantedId) !== null) {
            return $wantedId;
        }
        $created = $this->taskLists->create($username, ['id' => $wantedId, 'name' => $name]);

        return (string) ($created['id'] ?? $wantedId);
    }

    /** One Google event (all instances of one UID) into a calendar. */
    public function upsertEvent(string $username, string $calendarId, string $uid, string $ics): string
    {
        $instance = $this->calendars->findAccessibleCalendar($username, $calendarId)
            ?? throw new ApiHttpException(404, 'Calendar not found.', 'not_found');

        return $this->upsertObject($username, 'event', $instance, $uid, $ics, function () use ($username, $calendarId, $ics): void {
            $result = $this->events->importFromIcs($username, $ics, $calendarId);
            self::throwFirstError($result['errors']);
        });
    }

    public function upsertTask(string $username, string $listId, string $uid, string $ics): string
    {
        $instance = $this->taskLists->findAccessibleTaskList($username, $listId)
            ?? throw new ApiHttpException(404, 'Task list not found.', 'not_found');

        return $this->upsertObject($username, 'task', $instance, $uid, $ics, function () use ($username, $listId, $ics): void {
            $result = $this->tasks->importFromIcs($username, $ics, $listId);
            self::throwFirstError($result['errors']);
        });
    }

    /** A Keep note into the person's default notebook, tag google-keep. */
    public function upsertNote(string $username, string $keepId, ?string $title, string $markdown): string
    {
        $notebookId = 'notes-general';
        $instance = $this->notebooks->findAccessibleNotebook($username, $notebookId)
            ?? throw new ApiHttpException(404, 'Notebook not found.', 'not_found');
        $uid = Uuid::uuid5(self::NOTE_NAMESPACE, $keepId)->toString();
        $source = json_encode([$title, $markdown], JSON_THROW_ON_ERROR);

        return $this->upsertObject($username, 'note', $instance, $uid, $source, function () use ($username, $notebookId, $uid, $title, $markdown): void {
            $this->notes->create($username, [
                'notebookId' => $notebookId,
                'uid' => $uid,
                'title' => $title,
                'body' => $markdown,
                'categories' => ['google-keep'],
            ], allowStoredTags: true);
        }, $keepId);
    }

    /**
     * vCards into the person's own address book, each one upserted by UID. Group cards go
     * last so their members resolve.
     *
     * @param  list<array{uid: string, data: string}>  $cards
     * @return array{created: int, replaced: int, already_there: int, failed: list<array{item: string, reason: string}>}
     */
    public function upsertCards(string $username, array $cards): array
    {
        $bookApiId = 'default';
        $book = $this->addressBooks->requireAccessibleBook($username, $bookApiId);
        $tally = ['created' => 0, 'replaced' => 0, 'already_there' => 0, 'failed' => []];
        $pending = [];
        foreach ($cards as $card) {
            $fp = hash('sha256', $card['data']);
            $item = $this->item($username, 'card', $card['uid']);
            $existing = $this->cardByUid($book, $card['uid']);
            if ($item !== null && $item->fingerprint === $fp && $existing !== null) {
                $tally['already_there']++;

                continue;
            }
            $pending[] = $card + ['fp' => $fp, 'existing' => $existing, 'outcome' => $existing !== null ? 'replaced' : 'created'];
        }
        $max = (int) config('wgw.contacts.import_max_bytes', 8_388_608);
        foreach ($this->cardBatches($pending, $max) as $batch) {
            $failed = $this->importCardBatch($username, $book, $bookApiId, $batch);
            if ($failed !== null && count($batch) > 1) {
                // One bad card must not cost the others: retry each alone, in its own transaction.
                $failed = [];
                foreach ($batch as $card) {
                    $failed += $this->importCardBatch($username, $book, $bookApiId, [$card]) ?? [];
                }
            }
            foreach ($batch as $card) {
                $reason = $failed[$card['uid']] ?? null;
                if ($reason !== null) {
                    $tally['failed'][] = ['item' => 'contact '.$card['uid'], 'reason' => $reason];

                    continue;
                }
                if ($card['outcome'] === 'replaced') {
                    $tally['replaced']++;
                } else {
                    $tally['created']++;
                }
                $this->remember($username, 'card', $card['uid'], $card['fp'], $bookApiId);
            }
        }

        return $tally;
    }

    /**
     * Group cards into batches of at most 50 under the import byte cap (a single oversized card is its own batch).
     *
     * @param  list<array<string, mixed>>  $cards
     * @return list<list<array<string, mixed>>>
     */
    private function cardBatches(array $cards, int $maxBytes): array
    {
        $batches = [];
        $current = [];
        $bytes = 0;
        foreach ($cards as $card) {
            $size = strlen((string) $card['data']) + 2;
            if ($current !== [] && (count($current) >= 50 || ($maxBytes > 0 && $bytes + $size > $maxBytes))) {
                $batches[] = $current;
                $current = [];
                $bytes = 0;
            }
            $current[] = $card;
            $bytes += $size;
        }
        if ($current !== []) {
            $batches[] = $current;
        }

        return $batches;
    }

    /**
     * Delete the replaced cards and import the batch in one transaction, so a rejected import
     * restores them. Returns null when every card went in, else uid => reason.
     *
     * @param  list<array<string, mixed>>  $batch
     * @return array<string, string>|null
     */
    private function importCardBatch(string $username, Addressbook $book, string $bookApiId, array $batch): ?array
    {
        $errors = [];

        try {
            DB::connection('wgw')->transaction(function () use ($username, $book, $bookApiId, $batch, &$errors): void {
                foreach ($batch as $card) {
                    if ($card['existing'] !== null) {
                        WgwCardBackend::fromConnection()->deleteCard((int) $book->id, (string) $card['existing']->uri);
                    }
                }
                $result = $this->cards->importVcards($username, implode("\r\n", array_column($batch, 'data')), $bookApiId);
                foreach ($result['errors'] as $error) {
                    $errors[(string) ($batch[$error['index']]['uid'] ?? '')] = (string) $error['message'];
                }
                if ($errors !== []) {
                    throw new \RuntimeException('Some cards were rejected.');
                }
            });
        } catch (\Throwable $e) {
            if ($errors !== []) {
                return $errors;
            }

            return array_fill_keys(array_map(static fn (array $c): string => (string) $c['uid'], $batch), $e->getMessage());
        }

        return null;
    }

    /**
     * @param  \Closure(): void  $import
     */
    private function upsertObject(string $username, string $type, CalendarInstance $instance, string $uid, string $source, \Closure $import, ?string $googleId = null): string
    {
        $googleId ??= $uid;
        $fp = hash('sha256', $source);
        $item = $this->item($username, $type, $googleId);
        $existing = CalendarObject::query()
            ->where('calendarid', (int) $instance->calendarid)
            ->where('uid', $uid)
            ->first(['id', 'uri']);
        if ($item !== null && $item->fingerprint === $fp && $existing !== null) {
            return self::ALREADY;
        }
        $outcome = $existing !== null ? self::REPLACED : self::CREATED;
        // Delete and import together: a failed import rolls the old copy back.
        DB::connection('wgw')->transaction(function () use ($existing, $instance, $import): void {
            if ($existing !== null) {
                $this->backends->calBackend()->deleteCalendarObject([(int) $instance->calendarid, (int) $instance->id], (string) $existing->uri);
            }
            $import();
        });
        $this->remember($username, $type, $googleId, $fp, (string) $instance->uri);

        return $outcome;
    }

    /**
     * @param  list<array{index: int, message: string, code?: string}>  $errors
     */
    private static function throwFirstError(array $errors): void
    {
        if ($errors !== []) {
            throw new \RuntimeException($errors[0]['message'].(isset($errors[0]['code']) ? ' ('.$errors[0]['code'].')' : ''));
        }
    }

    private function cardByUid(Addressbook $book, string $uid): ?Card
    {
        $normalized = CardUid::normalize($uid);

        return $normalized === null ? null : Card::query()
            ->where('addressbookid', (int) $book->id)
            ->where('uid', $normalized)
            ->first(['id', 'uri']);
    }

    public function item(string $owner, string $type, string $googleId): ?GoogleMigrationItem
    {
        return GoogleMigrationItem::query()->where(['owner' => $owner, 'type' => $type, 'google_id' => $googleId])->first();
    }

    public function remember(string $owner, string $type, string $googleId, string $fingerprint, string $ref): void
    {
        GoogleMigrationItem::query()->updateOrCreate(
            ['owner' => $owner, 'type' => $type, 'google_id' => $googleId],
            ['fingerprint' => $fingerprint, 'ref' => $ref],
        );
    }
}
