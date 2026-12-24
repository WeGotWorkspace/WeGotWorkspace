<?php

declare(strict_types=1);

namespace App\Services\Chat\Conversion;

use App\Models\CalendarObject;
use App\Services\LinkPreviews\LinkPreviewSnapshot;
use App\Services\Threads\ThreadEntryJournal;
use DateTimeImmutable;
use Sabre\VObject\Component\VJournal;

/**
 * Chat message <-> VJOURNAL mapping (Epic #701; mirrors NoteJournalConverter).
 *
 * VJOURNAL is a serialization format here, not a semantic fit — these objects
 * are never DAV-visible (WgwCalendarBackend):
 * - UID           = message id, client-generated ULID (idempotent retries,
 *                   lexicographically time-sortable read-marker tiebreak)
 * - DTSTAMP       = server-assigned created timestamp, never touched again —
 *                   the ordering source of truth together with the UID
 * - DESCRIPTION   = body (cleared on tombstones)
 * - X-WGW-AUTHOR  = author principal username
 * - RELATED-TO    = thread parent message id
 * - SEQUENCE      = bumped ONLY on author body edits (LWW for edits); reaction
 *                   toggles and tombstones never touch it
 * - LAST-MODIFIED = last author body edit (editedAt)
 * - STATUS:CANCELLED + X-WGW-DELETED-AT = delete tombstone
 * - X-WGW-REACTIONS = JSON array [{emoji, authors: [username]}], rewritten
 *                   server-side inside a transaction (OR-set toggle semantics)
 * - X-WGW-MENTIONS  = JSON array [{id, displayName}] of @principals
 * - ATTACH;FMTTYPE=…;X-WGW-FILENAME=…;X-WGW-SIZE=…:drive:{nodeId}
 *                   = images in the channel's hidden folder (#2495); chat
 *                   only, never edited, dropped on tombstones
 * - ATTACH;X-WGW-KIND=ref;FMTTYPE=…;X-WGW-FILENAME=…;X-WGW-SIZE=…:drive:{nodeId}
 *                   = a reference to a Drive file (#1625), never a copy; the
 *                   type, name and size are a snapshot for logs only. A
 *                   line without X-WGW-KIND is an uploaded image.
 * - X-WGW-PREVIEWS  = JSON array of server-issued outside link previews
 *                   (#2492, contract LinkPreview); written on create, pruned
 *                   by edits to the URLs still in the body, dropped on
 *                   tombstones
 *
 * All of these live in the shared ThreadEntryJournal (#2173 chunk A); this
 * class keeps Chat's property order, error wording and read shape.
 */
final class ChatMessageJournalConverter
{
    public const MAX_BODY_BYTES = ThreadEntryJournal::MAX_BODY_BYTES;

    private const LABEL = 'Message';

    private const DRIVE_URI = 'drive:';

    private const PREVIEWS = 'X-WGW-PREVIEWS';

    private const KIND = 'X-WGW-KIND';

    private const KIND_REF = 'ref';

    private readonly ThreadEntryJournal $journal;

    public function __construct()
    {
        $this->journal = new ThreadEntryJournal(self::LABEL);
    }

    public static function normalizeUlid(string $id): string
    {
        return ThreadEntryJournal::normalizeUlid($id, self::LABEL);
    }

    /**
     * @param  array{id: string, body: string, author: string, parentId?: string|null, mentions?: list<array{id: string, displayName?: string}>, attachments?: list<array{nodeId: string, name: string, type: string, size: int}>, files?: list<array{nodeId: string, name: string, type: string, size: int}>, previews?: list<array<string, mixed>>}  $message
     */
    public function toIcs(array $message, DateTimeImmutable $createdAt): string
    {
        [$calendar, $journal] = $this->journal->create(
            (string) $message['id'],
            $createdAt,
            (string) $message['body'],
            (string) $message['author'],
        );
        $this->journal->addParent($journal, $message['parentId'] ?? null);
        $this->journal->addMentions($journal, $message['mentions'] ?? []);
        foreach ($message['attachments'] ?? [] as $attachment) {
            $journal->add('ATTACH', self::DRIVE_URI.$attachment['nodeId'], [
                'FMTTYPE' => $attachment['type'],
                'X-WGW-FILENAME' => $attachment['name'],
                'X-WGW-SIZE' => (string) $attachment['size'],
            ]);
        }
        foreach ($message['files'] ?? [] as $file) {
            $journal->add('ATTACH', self::DRIVE_URI.$file['nodeId'], [
                self::KIND => self::KIND_REF,
                'FMTTYPE' => $file['type'],
                'X-WGW-FILENAME' => $file['name'],
                'X-WGW-SIZE' => (string) $file['size'],
            ]);
        }
        $this->setPreviews($journal, $message['previews'] ?? []);
        $journal->SEQUENCE = 0;

        return $calendar->serialize();
    }

    /**
     * Author body edit: the ONLY mutation that bumps SEQUENCE.
     */
    public function applyEdit(string $ics, string $body, DateTimeImmutable $editedAt): string
    {
        return $this->journal->applyEdit($ics, $body, $editedAt);
    }

    /**
     * Rewrite the embedded link previews; an empty list removes the property.
     * Never touches SEQUENCE.
     *
     * @param  list<array<string, mixed>>  $previews
     */
    public function applyPreviews(string $ics, array $previews): string
    {
        [$calendar, $journal] = $this->journal->read($ics);
        $this->setPreviews($journal, $previews);

        return $calendar->serialize();
    }

    /**
     * Idempotent delete tombstone: body cleared, STATUS:CANCELLED, deletedAt
     * set once. Keeps thread integrity and stays visible in the changes feed.
     * Not an author body edit — SEQUENCE untouched.
     */
    public function applyTombstone(string $ics, DateTimeImmutable $deletedAt): string
    {
        $tombstoned = $this->journal->applyTombstone($ics, $deletedAt);
        [$calendar, $journal] = $this->journal->read($tombstoned);
        if (! isset($journal->ATTACH) && ! isset($journal->{self::PREVIEWS})) {
            return $tombstoned;
        }
        unset($journal->ATTACH, $journal->{self::PREVIEWS});

        return $calendar->serialize();
    }

    /**
     * Rewrite the full reaction state. Never touches SEQUENCE — the caller's
     * transaction is the serializer for concurrent toggles.
     *
     * @param  list<array{emoji: string, authors: list<string>}>  $reactions
     */
    public function applyReactions(string $ics, array $reactions): string
    {
        return $this->journal->applyReactions($ics, $reactions);
    }

    /**
     * @return array<string, mixed>
     */
    public function fromObject(CalendarObject $object, string $channelId): array
    {
        $raw = is_string($object->calendardata) ? $object->calendardata : (string) $object->calendardata;
        $message = $this->fromIcs($raw, (string) $object->uid);
        $message['channelId'] = $channelId;

        return $message;
    }

    /**
     * @return array<string, mixed>
     */
    public function fromIcs(string $ics, string $fallbackUid): array
    {
        [, $journal] = $this->journal->read($ics);

        $base = $this->journal->baseFields($journal, $fallbackUid);
        $tombstoned = $this->journal->isTombstoned($journal);
        $sequence = $this->journal->sequenceOf($journal);

        return [
            'id' => $base['id'],
            'authorId' => $base['authorId'],
            'body' => $tombstoned ? '' : $base['body'],
            'createdAt' => $base['createdAt'],
            'editedAt' => $sequence > 0 ? $this->journal->dateTimeValue($journal, 'LAST-MODIFIED') : null,
            'deletedAt' => $tombstoned
                ? (isset($journal->{'X-WGW-DELETED-AT'}) ? (string) $journal->{'X-WGW-DELETED-AT'} : null)
                : null,
            'parentId' => $base['parentId'],
            'reactions' => $this->journal->reactionsOf($journal),
            'mentions' => $this->journal->mentionsOf($journal),
            'attachments' => $tombstoned ? [] : $this->attachmentsOf($journal),
            'files' => $tombstoned ? [] : $this->fileNodeIdsOf($journal),
            'previews' => $tombstoned ? [] : $this->previewsOf($journal),
            'sequence' => $sequence,
        ];
    }

    /**
     * @return list<array{nodeId: string, name: string, type: string, size: int}>
     */
    private function attachmentsOf(VJournal $journal): array
    {
        $attachments = [];
        foreach ($journal->select('ATTACH') as $attach) {
            $value = (string) $attach->getValue();
            if (! str_starts_with($value, self::DRIVE_URI) || strlen($value) === strlen(self::DRIVE_URI) || isset($attach[self::KIND])) {
                continue;
            }
            $attachments[] = [
                'nodeId' => substr($value, strlen(self::DRIVE_URI)),
                'name' => isset($attach['X-WGW-FILENAME']) ? (string) $attach['X-WGW-FILENAME'] : '',
                'type' => isset($attach['FMTTYPE']) ? (string) $attach['FMTTYPE'] : '',
                'size' => isset($attach['X-WGW-SIZE']) ? max(0, (int) (string) $attach['X-WGW-SIZE']) : 0,
            ];
        }

        return $attachments;
    }

    /**
     * Node ids of the referenced Drive files, in stored order. Name, type and
     * size are never read back: readers get them live from the node.
     *
     * @return list<string>
     */
    private function fileNodeIdsOf(VJournal $journal): array
    {
        $ids = [];
        foreach ($journal->select('ATTACH') as $attach) {
            $value = (string) $attach->getValue();
            if (isset($attach[self::KIND]) && (string) $attach[self::KIND] === self::KIND_REF
                && str_starts_with($value, self::DRIVE_URI) && strlen($value) > strlen(self::DRIVE_URI)) {
                $ids[] = substr($value, strlen(self::DRIVE_URI));
            }
        }

        return $ids;
    }

    /**
     * @param  list<array<string, mixed>>  $previews
     */
    private function setPreviews(VJournal $journal, array $previews): void
    {
        unset($journal->{self::PREVIEWS});
        $previews = LinkPreviewSnapshot::sanitizeList($previews);
        if ($previews !== []) {
            $journal->add(self::PREVIEWS, json_encode($previews, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR));
        }
    }

    /**
     * @return list<array<string, mixed>>
     */
    private function previewsOf(VJournal $journal): array
    {
        if (! isset($journal->{self::PREVIEWS})) {
            return [];
        }

        return LinkPreviewSnapshot::sanitizeList(json_decode((string) $journal->{self::PREVIEWS}, true));
    }

    public function assertBodySize(string $body): void
    {
        $this->journal->assertBodySize($body);
    }
}
