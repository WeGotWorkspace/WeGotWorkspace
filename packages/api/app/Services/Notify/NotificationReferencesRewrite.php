<?php

declare(strict_types=1);

namespace App\Services\Notify;

use App\Models\CalendarObject;
use App\Models\DocsThreadIndex;
use App\Models\DriveShare;
use App\Models\JmapFileNode;
use App\Models\Notification;
use App\Models\ThreadIndex;
use App\Services\Calendars\CalendarObjectFacts;
use App\Services\Docs\Conversion\DocsThreadJournalConverter;
use App\Services\Tasks\Conversion\IcsJmapTaskConverter;
use App\Services\Tasks\TaskLocator;
use App\Services\Tasks\Threads\TaskThreadSubject;
use App\Services\Threads\ThreadAuthorNames;
use App\Services\Threads\ThreadEntryStore;
use App\Storage\StoragePaths;
use Illuminate\Database\Eloquent\Collection;
use Illuminate\Support\Facades\Log;

/**
 * Rewrites notification rows written before #3034 into the shape new rows
 * have: the references their kind's {@see NotificationSource} reads, the
 * kind's neutral line as title and no body. References a row did not store
 * are recovered per kind (spec section 6 of #3034); a row whose references
 * cannot be recovered keeps only the neutral line, with no facts.
 *
 * Rows in reference shape already (written since, or rewritten before) are
 * left alone, so running it again changes nothing. Kinds without a source
 * are never touched.
 */
final class NotificationReferencesRewrite
{
    public const CHUNK = 200;

    /** Copied text any kind stored before #3034; no kind keeps one of these as a reference. */
    private const TEXT_KEYS = [
        'actor', 'calendarName', 'channelName', 'collectionName', 'fileName', 'listName',
        'location', 'notebookName', 'path', 'roomName', 'snippet', 'summary',
    ];

    /** The kinds whose rows store references, as `domain.action`. */
    private const KINDS = [
        'chat.message_posted', 'chat.mentioned', 'meet.started',
        'docs.shared', 'docs.thread_activity', 'docs.mentioned', 'sheets.mentioned',
        'tasks.mentioned', 'tasks.assigned', 'tasks.status_changed',
        'calendar.alert_due', 'tasks.alert_due', 'calendar.invite', 'calendar.rsvp',
        'calendar.shared', 'notes.shared', 'tasks.list_shared',
    ];

    private bool $meetFactsFresh = false;

    public function __construct(
        private readonly NotificationViews $views,
        private readonly NotificationInboxMarkers $markers,
        private readonly StoragePaths $paths,
        private readonly NotificationUsernames $usernames,
        private readonly NotificationCalendarRecovery $calendar,
        private readonly CalendarObjectFacts $facts,
        private readonly TaskLocator $tasks,
        private readonly IcsJmapTaskConverter $taskConverter,
        private readonly ThreadEntryStore $threads,
        private readonly DocsThreadJournalConverter $docsConverter,
    ) {}

    /**
     * Rewrites every row of a kind with a source that still holds copied
     * text, in chunks by id. Returns how many rows were rewritten.
     */
    public function run(): int
    {
        $kinds = array_values(array_filter(self::KINDS, function (string $kind): bool {
            [$domain, $action] = explode('.', $kind, 2);

            return $this->views->sourceForKind($domain, $action) !== null;
        }));
        if ($kinds === []) {
            return 0;
        }
        $rewritten = 0;
        Notification::query()
            ->where(static function ($query) use ($kinds): void {
                foreach ($kinds as $kind) {
                    [$domain, $action] = explode('.', $kind, 2);
                    $query->orWhere(static fn ($kindQuery) => $kindQuery->where('domain', $domain)->where('action', $action));
                }
            })
            ->chunkById(self::CHUNK, function (Collection $rows) use (&$rewritten): void {
                /** @var Collection<int, Notification> $rows */
                $rewritten += $this->rewriteChunk(array_values($rows->all()));
            }, 'id');

        return $rewritten;
    }

    /**
     * @param  list<Notification>  $rows
     */
    private function rewriteChunk(array $rows): int
    {
        /** @var array<string, list<Notification>> $byKind */
        $byKind = [];
        foreach ($rows as $row) {
            if ($this->needsRewrite($row)) {
                $byKind[$row->domain.'.'.$row->action][] = $row;
            }
        }
        $principals = [];
        $count = 0;
        foreach ($byKind as $kind => $kindRows) {
            [$domain, $action] = explode('.', $kind, 2);
            $source = $this->views->sourceForKind($domain, $action);
            if ($source === null) {
                continue;
            }
            try {
                $recovered = $this->recover($kind, $kindRows);
            } catch (\Throwable $e) {
                // A lookup that fails must not stop an upgrade: these rows keep the neutral line.
                Log::warning('notification_references_rewrite_failed', ['kind' => $kind, 'rows' => count($kindRows), 'error' => $e->getMessage()]);
                $recovered = [];
            }
            foreach ($kindRows as $row) {
                $facts = $recovered[(string) $row->id] ?? null;
                $references = $facts === null ? null : $source->references($facts);
                if ($references === null || $references === [] || ! $source->handles($references)) {
                    $references = null;
                }
                Notification::query()->whereKey($row->id)->update([
                    'data' => $references === null ? null : json_encode($references, JSON_THROW_ON_ERROR),
                    'title' => NotificationNeutralTitle::for($domain, $action),
                    'body' => null,
                ]);
                $principals[(string) $row->principal] = true;
                $count++;
            }
        }
        // The rows were updated past their model events: move each bell's marker once.
        foreach (array_keys($principals) as $principal) {
            $this->markers->bump((string) $principal);
        }

        return $count;
    }

    /** A row still holds copied text, or a title or body that is not the neutral line. */
    private function needsRewrite(Notification $row): bool
    {
        $data = NotificationRowFacts::dataOf($row);
        foreach (self::TEXT_KEYS as $key) {
            if (array_key_exists($key, $data)) {
                return true;
            }
        }

        return $row->title !== NotificationNeutralTitle::for((string) $row->domain, (string) $row->action)
            || $row->body !== null;
    }

    /**
     * The facts each row keeps, before the source filters them to its
     * references: null when a reference cannot be recovered.
     *
     * @param  list<Notification>  $rows  rows of one kind
     * @return array<string, array<string, mixed>|null> by row id
     */
    private function recover(string $kind, array $rows): array
    {
        return match ($kind) {
            'chat.message_posted', 'chat.mentioned' => $this->chat($rows),
            'meet.started' => $this->meet($rows),
            'docs.shared' => $this->docsShared($rows),
            'docs.thread_activity' => $this->docsThreadActivity($rows),
            'docs.mentioned', 'sheets.mentioned' => $this->docsMentioned($rows),
            'tasks.mentioned' => $this->tasksMentioned($rows),
            'tasks.assigned', 'tasks.status_changed' => $this->withActor($rows),
            'calendar.alert_due', 'tasks.alert_due' => $this->alertDue($rows),
            'calendar.invite' => $this->calendar->invite($rows),
            'calendar.rsvp' => $this->calendar->rsvp($rows),
            'calendar.shared', 'notes.shared', 'tasks.list_shared' => $this->calendar->collectionShared($rows),
            default => [],
        };
    }

    /**
     * The message id is on `data` for a mention and in `tag` for a post.
     *
     * @param  list<Notification>  $rows
     * @return array<string, array<string, mixed>|null>
     */
    private function chat(array $rows): array
    {
        $out = [];
        foreach ($rows as $row) {
            $data = NotificationRowFacts::dataOf($row);
            $messageId = NotificationRowFacts::nonEmpty($data['messageId'] ?? null)
                ?? NotificationRowFacts::after((string) $row->tag, 'chat.message:')
                ?? NotificationRowFacts::after((string) $row->tag, 'chat.mentioned:');
            $out[(string) $row->id] = $messageId === null ? null : [...$data, 'messageId' => $messageId];
        }

        return $out;
    }

    /**
     * The uids of the events that link the room, as a new row keeps them,
     * and the starter matched by display name.
     *
     * @param  list<Notification>  $rows
     * @return array<string, array<string, mixed>|null>
     */
    private function meet(array $rows): array
    {
        if (! $this->meetFactsFresh) {
            $this->facts->refresh();
            $this->meetFactsFresh = true;
        }
        $actors = $this->usernames->byDisplayName(array_map(static fn (Notification $row): string => (string) (NotificationRowFacts::dataOf($row)['actor'] ?? ''), $rows));
        $uidsByRoom = [];
        $out = [];
        foreach ($rows as $row) {
            $data = NotificationRowFacts::dataOf($row);
            $room = NotificationRowFacts::nonEmpty($data['room'] ?? null);
            if ($room === null) {
                $out[(string) $row->id] = null;

                continue;
            }
            $uidsByRoom[$room] ??= $this->meetUids($room);
            $facts = [...$data, 'uids' => $uidsByRoom[$room]];
            unset($facts['actorUsername']);
            $actor = $actors[trim((string) ($data['actor'] ?? ''))] ?? null;
            if ($actor !== null) {
                $facts['actorUsername'] = $actor;
            }
            $out[(string) $row->id] = $facts;
        }

        return $out;
    }

    /**
     * @return list<string>
     */
    private function meetUids(string $room): array
    {
        $needle = strtolower(trim($room));
        $uids = [];
        foreach (CalendarObject::query()
            ->where('componenttype', 'VEVENT')
            ->whereIn('id', $this->facts->objectIds(CalendarObjectFacts::MEET_ROOM, $needle))
            ->limit(50)
            ->pluck('uid') as $uid) {
            if (is_string($uid) && $uid !== '') {
                $uids[$uid] = $uid;
            }
        }

        return array_values($uids);
    }

    /**
     * The node from the share in `tag` (its row holds the current path), else
     * from the stored path. The sharer is the share's owner, else matched by
     * display name.
     *
     * @param  list<Notification>  $rows
     * @return array<string, array<string, mixed>|null>
     */
    private function docsShared(array $rows): array
    {
        $shareIds = [];
        foreach ($rows as $row) {
            $shareId = NotificationRowFacts::after((string) $row->tag, 'docs.shared:');
            if ($shareId !== null) {
                $shareIds[] = $shareId;
            }
        }
        /** @var array<string, DriveShare> $shares */
        $shares = $shareIds === [] ? [] : DriveShare::query()->whereIn('id', array_values(array_unique($shareIds)))->get()->keyBy('id')->all();
        $keys = [];
        foreach ($rows as $row) {
            $share = $shares[(string) NotificationRowFacts::after((string) $row->tag, 'docs.shared:')] ?? null;
            $keys[] = $share === null ? null : $this->storageKey($share->path);
            $keys[] = $this->storageKey(NotificationRowFacts::dataOf($row)['path'] ?? null);
        }
        $nodes = $this->liveNodeIdsByKey(array_values(array_filter($keys, static fn (?string $key): bool => $key !== null)));
        $actors = $this->usernames->byDisplayName(array_map(static fn (Notification $row): string => (string) (NotificationRowFacts::dataOf($row)['actor'] ?? ''), $rows));

        $out = [];
        foreach ($rows as $row) {
            $data = NotificationRowFacts::dataOf($row);
            $shareId = NotificationRowFacts::after((string) $row->tag, 'docs.shared:');
            $share = $shareId === null ? null : ($shares[$shareId] ?? null);
            $nodeId = $nodes[(string) ($share === null ? '' : $this->storageKey($share->path))]
                ?? $nodes[(string) $this->storageKey($data['path'] ?? null)]
                ?? null;
            if ($nodeId === null) {
                $out[(string) $row->id] = null;

                continue;
            }
            $facts = ['nodeId' => $nodeId];
            if ($shareId !== null) {
                $facts['shareId'] = $shareId;
            }
            $actor = $share !== null && $share->owner_username !== ''
                ? strtolower($share->owner_username)
                : ($actors[trim((string) ($data['actor'] ?? ''))] ?? null);
            if ($actor !== null) {
                $facts['actorUsername'] = $actor;
            }
            $out[(string) $row->id] = $facts;
        }

        return $out;
    }

    /**
     * The node from `navigate`, else from the stored path; the thread and
     * message ids are on `data`, and the author is read from the message.
     *
     * @param  list<Notification>  $rows
     * @return array<string, array<string, mixed>|null>
     */
    private function docsThreadActivity(array $rows): array
    {
        $nodes = $this->docNodes($rows);
        $out = [];
        foreach ($rows as $row) {
            $nodeId = $nodes[(string) $row->id] ?? null;
            $out[(string) $row->id] = $nodeId === null ? null : [...NotificationRowFacts::dataOf($row), 'nodeId' => $nodeId];
        }

        return $out;
    }

    /**
     * `tag` holds the thread, not the message: the message is the newest in
     * that thread that names the reader and whose author is the stored actor;
     * while the row holds its snippet, one naming the reader whose body starts
     * with it wins. None found: the neutral line.
     *
     * @param  list<Notification>  $rows
     * @return array<string, array<string, mixed>|null>
     */
    private function docsMentioned(array $rows): array
    {
        $nodes = $this->docNodes($rows);
        $roots = [];
        foreach ($rows as $row) {
            $root = NotificationRowFacts::nonEmpty(NotificationRowFacts::dataOf($row)['subjectId'] ?? null);
            if ($root !== null) {
                $roots[$root] = $root;
                $roots[strtoupper($root)] = strtoupper($root);
            }
        }
        $messagesByThread = $this->docsThreadMessages(array_values($roots));
        $names = ThreadAuthorNames::lookup(array_values(array_unique(array_merge([], ...array_map(
            static fn (array $messages): array => array_map(static fn (array $message): string => $message['author'], $messages),
            array_values($messagesByThread),
        )))));

        $out = [];
        foreach ($rows as $row) {
            $data = NotificationRowFacts::dataOf($row);
            $nodeId = $nodes[(string) $row->id] ?? null;
            $root = strtoupper((string) ($data['subjectId'] ?? ''));
            $messageId = $nodeId === null ? null : $this->pickMention(
                $messagesByThread[$root] ?? [],
                strtolower((string) $row->principal),
                $data,
                $names,
                static fn (string $body): array => DocsThreadActivityNotify::mentionUsernamesFromBody($body),
            );
            $out[(string) $row->id] = $messageId === null ? null : [...$data, 'nodeId' => $nodeId, 'messageId' => $messageId['id']];
        }

        return $out;
    }

    /**
     * The messages of these threads, root and replies, newest first.
     *
     * @param  list<string>  $roots
     * @return array<string, list<array{id: string, author: string, body: string, mentions: list<string>|null}>> by upper-cased root id
     */
    private function docsThreadMessages(array $roots): array
    {
        if ($roots === []) {
            return [];
        }
        $index = DocsThreadIndex::query()
            ->where(static fn ($query) => $query->whereIn('uid', $roots)->orWhereIn('parent_uid', $roots))
            ->get(['calendarid', 'uid', 'parent_uid']);
        /** @var array<int, list<string>> $uidsByPool */
        $uidsByPool = [];
        /** @var array<string, string> $rootOf */
        $rootOf = [];
        foreach ($index as $entry) {
            $uid = (string) $entry->uid;
            $uidsByPool[(int) $entry->calendarid][] = $uid;
            $parent = $entry->parent_uid;
            $rootOf[(int) $entry->calendarid.' '.$uid] = strtoupper(is_string($parent) && $parent !== '' ? $parent : $uid);
        }
        $messages = [];
        foreach ($uidsByPool as $pool => $uids) {
            foreach (CalendarObject::query()
                ->where('calendarid', $pool)
                ->whereIn('uid', $uids)
                ->where('componenttype', 'VJOURNAL')
                ->get() as $object) {
                try {
                    $message = $this->docsConverter->fromObject($object);
                } catch (\Throwable) {
                    continue;
                }
                $root = $rootOf[$pool.' '.(string) $object->uid] ?? null;
                if ($root === null) {
                    continue;
                }
                $messages[$root][] = [
                    'id' => (string) ($message['id'] ?? $object->uid),
                    'author' => strtolower(trim((string) ($message['authorId'] ?? ''))),
                    'body' => (string) ($message['body'] ?? ''),
                    'mentions' => null,
                    'at' => (string) ($message['createdAt'] ?? ''),
                ];
            }
        }
        $out = [];
        foreach ($messages as $root => $list) {
            usort($list, static fn (array $a, array $b): int => [$b['at'], $b['id']] <=> [$a['at'], $a['id']]);
            $out[(string) $root] = array_map(static fn (array $message): array => [
                'id' => $message['id'],
                'author' => $message['author'],
                'body' => $message['body'],
                'mentions' => $message['mentions'],
            ], $list);
        }

        return $out;
    }

    /**
     * As {@see docsMentioned()}, for a task's thread: the entry names the
     * reader in its mentions. The entry's author is the row's actor.
     *
     * @param  list<Notification>  $rows
     * @return array<string, array<string, mixed>|null>
     */
    private function tasksMentioned(array $rows): array
    {
        /** @var array<string, list<Notification>> $byReader */
        $byReader = [];
        foreach ($rows as $row) {
            $byReader[strtolower((string) $row->principal)][] = $row;
        }
        $out = [];
        foreach ($byReader as $reader => $readerRows) {
            $reader = (string) $reader;
            $taskIds = [];
            foreach ($readerRows as $row) {
                $taskId = NotificationRowFacts::nonEmpty(NotificationRowFacts::dataOf($row)['subjectId'] ?? null);
                if ($taskId !== null) {
                    $taskIds[] = $taskId;
                }
            }
            $found = $this->tasks->findMany($reader, array_values(array_unique($taskIds)));
            /** @var array<string, string> $keyOf thread subject key by task id */
            $keyOf = [];
            foreach ($found as $taskId => $hit) {
                $raw = is_string($hit['object']->calendardata) ? $hit['object']->calendardata : (string) $hit['object']->calendardata;
                $task = $raw === '' ? null : $this->taskConverter->taskFromIcsComponent($raw, (string) $hit['object']->uri, '', $hit['vtodoUid']);
                $uid = is_array($task) ? (string) ($task['uid'] ?? '') : '';
                if ($uid !== '') {
                    $keyOf[(string) $taskId] = (int) $hit['object']->calendarid.':'.TaskThreadSubject::localKey($uid);
                }
            }
            $entries = $this->taskThreadEntries(array_values(array_unique($keyOf)));
            $names = ThreadAuthorNames::lookup(array_values(array_unique(array_merge([], ...array_map(
                static fn (array $list): array => array_map(static fn (array $entry): string => $entry['author'], $list),
                array_values($entries),
            )))));
            foreach ($readerRows as $row) {
                $data = NotificationRowFacts::dataOf($row);
                $key = $keyOf[(string) ($data['subjectId'] ?? '')] ?? null;
                $entry = $key === null ? null : $this->pickMention($entries[$key] ?? [], $reader, $data, $names, null);
                $out[(string) $row->id] = $entry === null ? null : [...$data, 'entryId' => $entry['id'], 'actorUsername' => $entry['author']];
            }
        }

        return $out;
    }

    /**
     * Live entries of these task threads, newest first.
     *
     * @param  list<string>  $keys
     * @return array<string, list<array{id: string, author: string, body: string, mentions: list<string>|null}>> by subject key
     */
    private function taskThreadEntries(array $keys): array
    {
        if ($keys === []) {
            return [];
        }
        $index = array_values(ThreadIndex::query()
            ->where('subject_type', TaskThreadSubject::TYPE)
            ->whereIn('subject_key', $keys)
            ->orderByDesc('created_at')
            ->orderByDesc('id')
            ->get()
            ->all());
        $raw = $this->threads->rawForRows($index);
        $journal = $this->threads->journal();
        $out = [];
        foreach ($index as $entry) {
            $ics = $raw[(string) $entry->uid] ?? null;
            if (! is_string($ics)) {
                continue;
            }
            try {
                [, $journalEntry] = $journal->read($ics);
            } catch (\Throwable) {
                continue;
            }
            if ($journal->isTombstoned($journalEntry)) {
                continue;
            }
            $out[(string) $entry->subject_key][] = [
                'id' => (string) $entry->uid,
                'author' => strtolower((string) $entry->author),
                'body' => isset($journalEntry->DESCRIPTION) ? (string) $journalEntry->DESCRIPTION : '',
                'mentions' => array_map(static fn (array $mention): string => $mention['id'], $journal->mentionsOf($journalEntry)),
            ];
        }

        return $out;
    }

    /**
     * The newest entry that names the reader: one whose body starts with the
     * stored snippet first, else one whose author is the stored actor.
     *
     * @param  list<array{id: string, author: string, body: string, mentions: list<string>|null}>  $entries  newest first
     * @param  array<string, mixed>  $data
     * @param  array<string, string>  $names  display name by username
     * @param  (\Closure(string): list<string>)|null  $mentionsInBody  for entries that store no mentions
     * @return array{id: string, author: string, body: string, mentions: list<string>|null}|null
     */
    private function pickMention(array $entries, string $reader, array $data, array $names, ?\Closure $mentionsInBody): ?array
    {
        $naming = array_values(array_filter($entries, static function (array $entry) use ($reader, $mentionsInBody): bool {
            $mentions = $entry['mentions'] ?? ($mentionsInBody === null ? [] : $mentionsInBody($entry['body']));

            return in_array($reader, array_map('strtolower', $mentions), true);
        }));
        $snippet = trim((string) ($data['snippet'] ?? ''));
        if ($snippet !== '') {
            foreach ($naming as $entry) {
                if (str_starts_with(trim($entry['body']), $snippet)) {
                    return $entry;
                }
            }
        }
        $actor = trim((string) ($data['actor'] ?? ''));
        if ($actor === '') {
            return null;
        }
        foreach ($naming as $entry) {
            if (($names[$entry['author']] ?? $entry['author']) === $actor || $entry['author'] === strtolower($actor)) {
                return $entry;
            }
        }

        return null;
    }

    /**
     * Node ids of rows about a doc: from `navigate` (`?id=`), which follows
     * renames, else from the stored path.
     *
     * @param  list<Notification>  $rows
     * @return array<string, string> node id by row id
     */
    private function docNodes(array $rows): array
    {
        $fromNavigate = [];
        $keys = [];
        foreach ($rows as $row) {
            if (preg_match('/[?&]id=(fn-[0-9a-f]{32})(?:&|$)/', (string) $row->navigate, $match) === 1) {
                $fromNavigate[(string) $row->id] = $match[1];
            }
            $key = $this->storageKey(NotificationRowFacts::dataOf($row)['path'] ?? null);
            if ($key !== null) {
                $keys[(string) $row->id] = $key;
            }
        }
        $liveByNavigate = $fromNavigate === [] ? [] : array_fill_keys(array_map('strval', JmapFileNode::query()
            ->whereIn('node_id', array_values(array_unique($fromNavigate)))
            ->whereNull('deleted_at')
            ->pluck('node_id')
            ->all()), true);
        $byKey = $this->liveNodeIdsByKey(array_values(array_unique($keys)));
        $out = [];
        foreach ($rows as $row) {
            $id = (string) $row->id;
            $nodeId = $fromNavigate[$id] ?? null;
            if ($nodeId !== null && isset($liveByNavigate[$nodeId])) {
                $out[$id] = $nodeId;

                continue;
            }
            $fromPath = isset($keys[$id]) ? ($byKey[$keys[$id]] ?? null) : null;
            // A node gone from the index still names the doc it was: the source reads it as gone.
            $chosen = $fromPath ?? $nodeId;
            if ($chosen !== null) {
                $out[$id] = $chosen;
            }
        }

        return $out;
    }

    /**
     * The actor matched by display name; the other facts are on `data`.
     *
     * @param  list<Notification>  $rows
     * @return array<string, array<string, mixed>|null>
     */
    private function withActor(array $rows): array
    {
        $actors = $this->usernames->byDisplayName(array_map(static fn (Notification $row): string => (string) (NotificationRowFacts::dataOf($row)['actor'] ?? ''), $rows));
        $out = [];
        foreach ($rows as $row) {
            $data = NotificationRowFacts::dataOf($row);
            $actor = $actors[trim((string) ($data['actor'] ?? ''))] ?? null;
            unset($data['actorUsername']);
            $out[(string) $row->id] = $actor === null ? $data : [...$data, 'actorUsername' => $actor];
        }

        return $out;
    }

    /**
     * The uid from `tag` (else `dedupe_key` without its principal): what
     * remains after `<domain>.alert_due:` and before `:<occurrence>:<alarm>`.
     *
     * @param  list<Notification>  $rows
     * @return array<string, array<string, mixed>|null>
     */
    private function alertDue(array $rows): array
    {
        $out = [];
        foreach ($rows as $row) {
            $prefix = $row->domain.'.alert_due:';
            $dedupe = (string) $row->dedupe_key;
            $principal = (string) $row->principal.':';
            if (str_starts_with(strtolower($dedupe), strtolower($principal))) {
                $dedupe = substr($dedupe, strlen($principal));
            }
            $uid = self::alertUid((string) $row->tag, $prefix) ?? self::alertUid($dedupe, $prefix);
            $out[(string) $row->id] = $uid === null ? null : [...NotificationRowFacts::dataOf($row), 'uid' => $uid];
        }

        return $out;
    }

    private static function alertUid(string $key, string $prefix): ?string
    {
        if (! str_starts_with($key, $prefix)) {
            return null;
        }
        $rest = substr($key, strlen($prefix));
        if (preg_match('/^(.+):\d{8}T\d{6}Z:\d+$/', $rest, $match) !== 1) {
            return null;
        }

        return $match[1];
    }

    /**
     * Files and folders for many storage keys in one query.
     *
     * @param  list<string>  $keys
     * @return array<string, string> storage key → node id; keys without a live node are left out
     */
    private function liveNodeIdsByKey(array $keys): array
    {
        if ($keys === []) {
            return [];
        }

        $ids = [];
        $rows = JmapFileNode::query()
            ->whereIn('storage_key', array_values(array_unique($keys)))
            ->whereNull('deleted_at')
            ->orderBy('id')
            ->get(['storage_key', 'node_id']);
        foreach ($rows as $row) {
            $ids[(string) $row->storage_key] ??= (string) $row->node_id;
        }

        return $ids;
    }

    private function storageKey(mixed $virtualPath): ?string
    {
        if (! is_string($virtualPath) || trim($virtualPath) === '') {
            return null;
        }
        $key = $this->paths->virtualToStorageKey($virtualPath);

        return $key === '' ? null : $key;
    }
}
