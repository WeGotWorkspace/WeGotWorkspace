<?php

declare(strict_types=1);

namespace App\Services\Notify;

use App\Models\CalendarCollectionMeta;
use App\Models\CalendarInstance;
use App\Models\CalendarObject;
use App\Models\DocsThreadIndex;
use App\Models\DriveShare;
use App\Models\JmapFileNode;
use App\Models\Notification;
use App\Models\Principal;
use App\Models\ThreadIndex;
use App\Services\Calendars\CalendarObjectFacts;
use App\Services\Calendars\CalendarPrincipalAddresses;
use App\Services\Calendars\CalendarRepository;
use App\Services\Calendars\CalendarSchedulingObjects;
use App\Services\Calendars\CollectionKind;
use App\Services\Docs\Conversion\DocsThreadJournalConverter;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Services\Notes\NotebookRepository;
use App\Services\Tasks\Conversion\IcsJmapTaskConverter;
use App\Services\Tasks\TaskListRepository;
use App\Services\Tasks\TaskLocator;
use App\Services\Tasks\Threads\TaskThreadSubject;
use App\Services\Threads\ThreadAuthorNames;
use App\Services\Threads\ThreadEntryStore;
use App\Storage\StoragePaths;
use Illuminate\Database\Eloquent\Collection;
use Illuminate\Support\Facades\Log;
use Sabre\DAV\Sharing\Plugin as SharingPlugin;
use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\Component\VEvent;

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

    /** Which collections a share row is about, by its domain. */
    private const COLLECTION_KINDS = [
        'calendar' => CollectionKind::EventCalendar,
        'notes' => CollectionKind::Notebook,
        'tasks' => CollectionKind::TaskList,
    ];

    /** The key that holds a share row's api id, by its domain. */
    private const COLLECTION_ID_KEYS = [
        'calendar' => 'calendarId',
        'notes' => 'notebookId',
        'tasks' => 'taskListId',
    ];

    private bool $meetFactsFresh = false;

    public function __construct(
        private readonly NotificationViews $views,
        private readonly NotificationInboxMarkers $markers,
        private readonly FileNodeIndexService $fileNodes,
        private readonly StoragePaths $paths,
        private readonly CalendarObjectFacts $facts,
        private readonly CalendarSchedulingObjects $scheduling,
        private readonly CalendarPrincipalAddresses $addresses,
        private readonly TaskLocator $tasks,
        private readonly IcsJmapTaskConverter $taskConverter,
        private readonly ThreadEntryStore $threads,
        private readonly DocsThreadJournalConverter $docsConverter,
        private readonly CalendarRepository $calendars,
        private readonly NotebookRepository $notebooks,
        private readonly TaskListRepository $taskLists,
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
        $data = self::dataOf($row);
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
            'calendar.invite' => $this->invite($rows),
            'calendar.rsvp' => $this->rsvp($rows),
            'calendar.shared', 'notes.shared', 'tasks.list_shared' => $this->collectionShared($rows),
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
            $data = self::dataOf($row);
            $messageId = self::nonEmpty($data['messageId'] ?? null)
                ?? self::after((string) $row->tag, 'chat.message:')
                ?? self::after((string) $row->tag, 'chat.mentioned:');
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
        $actors = $this->usernamesByDisplayName(array_map(static fn (Notification $row): string => (string) (self::dataOf($row)['actor'] ?? ''), $rows));
        $uidsByRoom = [];
        $out = [];
        foreach ($rows as $row) {
            $data = self::dataOf($row);
            $room = self::nonEmpty($data['room'] ?? null);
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
            $shareId = self::after((string) $row->tag, 'docs.shared:');
            if ($shareId !== null) {
                $shareIds[] = $shareId;
            }
        }
        /** @var array<string, DriveShare> $shares */
        $shares = $shareIds === [] ? [] : DriveShare::query()->whereIn('id', array_values(array_unique($shareIds)))->get()->keyBy('id')->all();
        $keys = [];
        foreach ($rows as $row) {
            $share = $shares[(string) self::after((string) $row->tag, 'docs.shared:')] ?? null;
            $keys[] = $share === null ? null : $this->storageKey($share->path);
            $keys[] = $this->storageKey(self::dataOf($row)['path'] ?? null);
        }
        $nodes = $this->fileNodes->liveNodeIdsByKey(array_values(array_filter($keys, static fn (?string $key): bool => $key !== null)));
        $actors = $this->usernamesByDisplayName(array_map(static fn (Notification $row): string => (string) (self::dataOf($row)['actor'] ?? ''), $rows));

        $out = [];
        foreach ($rows as $row) {
            $data = self::dataOf($row);
            $shareId = self::after((string) $row->tag, 'docs.shared:');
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
            $out[(string) $row->id] = $nodeId === null ? null : [...self::dataOf($row), 'nodeId' => $nodeId];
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
            $root = self::nonEmpty(self::dataOf($row)['subjectId'] ?? null);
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
            $data = self::dataOf($row);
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
                $taskId = self::nonEmpty(self::dataOf($row)['subjectId'] ?? null);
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
                $data = self::dataOf($row);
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
            $key = $this->storageKey(self::dataOf($row)['path'] ?? null);
            if ($key !== null) {
                $keys[(string) $row->id] = $key;
            }
        }
        $liveByNavigate = $fromNavigate === [] ? [] : array_fill_keys(array_map('strval', JmapFileNode::query()
            ->whereIn('node_id', array_values(array_unique($fromNavigate)))
            ->whereNull('deleted_at')
            ->pluck('node_id')
            ->all()), true);
        $byKey = $this->fileNodes->liveNodeIdsByKey(array_values(array_unique($keys)));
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
        $actors = $this->usernamesByDisplayName(array_map(static fn (Notification $row): string => (string) (self::dataOf($row)['actor'] ?? ''), $rows));
        $out = [];
        foreach ($rows as $row) {
            $data = self::dataOf($row);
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
            $out[(string) $row->id] = $uid === null ? null : [...self::dataOf($row), 'uid' => $uid];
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
     * The uid from `navigate` (`?invite=`), else `tag`; the organizer from the
     * recipient's copy of the event, its ORGANIZER mapped to an account.
     *
     * @param  list<Notification>  $rows
     * @return array<string, array<string, mixed>|null>
     */
    private function invite(array $rows): array
    {
        $uids = [];
        /** @var array<string, list<string>> $uidsByReader */
        $uidsByReader = [];
        foreach ($rows as $row) {
            $uid = self::queryParam((string) $row->navigate, 'invite') ?? self::after((string) $row->tag, 'calendar.invite:');
            if ($uid !== null) {
                $uids[(string) $row->id] = $uid;
                $uidsByReader[strtolower((string) $row->principal)][] = $uid;
            }
        }
        /** @var array<string, string> $organizerAddress mailto by "reader uid" */
        $organizerAddress = [];
        foreach ($uidsByReader as $reader => $readerUids) {
            foreach ($this->scheduling->attendeeCopies((string) $reader, array_values(array_unique($readerUids))) as $uid => $copy) {
                $event = $this->firstEvent($this->scheduling->parse($copy['object']));
                $organizer = $event !== null && isset($event->ORGANIZER) ? trim((string) $event->ORGANIZER) : '';
                if ($organizer !== '') {
                    $organizerAddress[$reader.' '.$uid] = $organizer;
                }
            }
        }
        $usernames = $this->usernamesForAddresses(array_values(array_unique($organizerAddress)));

        $out = [];
        foreach ($rows as $row) {
            $uid = $uids[(string) $row->id] ?? null;
            $address = $uid === null ? null : ($organizerAddress[strtolower((string) $row->principal).' '.$uid] ?? null);
            $organizer = $address === null ? null : ($usernames[$address] ?? null);
            $out[(string) $row->id] = $organizer === null ? null : [...self::dataOf($row), 'uid' => $uid, 'organizerUsername' => $organizer];
        }

        return $out;
    }

    /**
     * The attendee from `tag` (`calendar.rsvp:<uid>:<attendee>`); without
     * that shape, the one attendee on the organizer's event whose CN, address
     * or local display name is the stored actor and whose PARTSTAT is the
     * stored status.
     *
     * @param  list<Notification>  $rows
     * @return array<string, array<string, mixed>|null>
     */
    private function rsvp(array $rows): array
    {
        $out = [];
        /** @var array<string, list<Notification>> $fallback by reader */
        $fallback = [];
        foreach ($rows as $row) {
            $data = self::dataOf($row);
            $uid = self::nonEmpty($data['uid'] ?? null);
            if ($uid === null) {
                $out[(string) $row->id] = null;

                continue;
            }
            $attendee = self::after((string) $row->tag, 'calendar.rsvp:'.$uid.':');
            if ($attendee !== null) {
                $out[(string) $row->id] = [...$data, 'attendee' => strtolower($attendee)];

                continue;
            }
            $fallback[strtolower((string) $row->principal)][] = $row;
        }
        foreach ($fallback as $reader => $readerRows) {
            $uids = array_values(array_unique(array_map(static fn (Notification $row): string => (string) self::dataOf($row)['uid'], $readerRows)));
            $events = $this->scheduling->forNotifications((string) $reader, [], $uids)[1];
            foreach ($readerRows as $row) {
                $data = self::dataOf($row);
                $found = $events[(string) $data['uid']] ?? null;
                $event = $found === null ? null : $this->firstEvent($this->scheduling->parse($found['object']));
                $attendee = $event === null ? null : $this->attendeeOf($event, trim((string) ($data['actor'] ?? '')), strtolower((string) ($data['participationStatus'] ?? '')));
                $out[(string) $row->id] = $attendee === null ? null : [...$data, 'attendee' => $attendee];
            }
        }

        return $out;
    }

    /** The one attendee whose CN, address or local display name is $actor and whose PARTSTAT is $status: a username, else the address. */
    private function attendeeOf(VEvent $event, string $actor, string $status): ?string
    {
        if ($actor === '' || ! isset($event->ATTENDEE)) {
            return null;
        }
        $candidates = [];
        foreach ($event->ATTENDEE as $line) {
            $address = strtolower(trim((string) $line));
            $partstat = strtolower(trim((string) ($line['PARTSTAT'] ?? '')));
            if ($partstat !== $status) {
                continue;
            }
            $bare = str_starts_with($address, 'mailto:') ? substr($address, strlen('mailto:')) : $address;
            $candidates[$address] = ['bare' => $bare, 'cn' => trim((string) ($line['CN'] ?? ''))];
        }
        $usernames = $this->usernamesForAddresses(array_map('strval', array_keys($candidates)));
        $matches = [];
        foreach ($candidates as $address => $candidate) {
            $username = $usernames[(string) $address] ?? null;
            if ($candidate['cn'] === $actor
                || $candidate['bare'] === strtolower($actor)
                || ($username !== null && CalendarRsvpNotify::actorLabel($username) === $actor)) {
                $matches[(string) $address] = $username ?? $candidate['bare'];
            }
        }
        if (count($matches) !== 1) {
            return null;
        }

        return (string) reset($matches);
    }

    /**
     * The calendar the row is about: of the recipient's inbound shares, the
     * one whose owner instance's api id today is the stored key, among
     * collections of the row's kind. None or several: the neutral line.
     *
     * @param  list<Notification>  $rows
     * @return array<string, array<string, mixed>|null>
     */
    private function collectionShared(array $rows): array
    {
        $actors = $this->usernamesByDisplayName(array_map(static fn (Notification $row): string => (string) (self::dataOf($row)['actor'] ?? ''), $rows));
        /** @var array<string, list<Notification>> $byReader */
        $byReader = [];
        foreach ($rows as $row) {
            $byReader[strtolower((string) $row->principal)][] = $row;
        }
        $out = [];
        foreach ($byReader as $reader => $readerRows) {
            $calendarIds = CalendarInstance::query()
                ->where('principaluri', 'principals/'.$reader)
                ->whereIn('access', [SharingPlugin::ACCESS_READ, SharingPlugin::ACCESS_READWRITE])
                ->pluck('calendarid')
                ->map(static fn ($id): int => (int) $id)
                ->unique()
                ->values()
                ->all();
            $owners = $calendarIds === [] ? [] : array_values(CalendarInstance::query()
                ->whereIn('calendarid', $calendarIds)
                ->where('access', SharingPlugin::ACCESS_SHAREDOWNER)
                ->orderBy('id')
                ->get()
                ->all());
            $kinds = $calendarIds === [] ? [] : CalendarCollectionMeta::query()
                ->whereIn('calendarid', $calendarIds)
                ->pluck('kind', 'calendarid')
                ->all();
            foreach ($readerRows as $row) {
                $data = self::dataOf($row);
                $domain = (string) $row->domain;
                $key = self::nonEmpty($data[self::COLLECTION_ID_KEYS[$domain] ?? 'collectionId'] ?? null)
                    ?? self::nonEmpty($data['collectionId'] ?? null);
                $kind = self::COLLECTION_KINDS[$domain] ?? null;
                $actor = $actors[trim((string) ($data['actor'] ?? ''))] ?? null;
                /** @var array<int, string> $candidates owner principal uri by calendar id */
                $candidates = [];
                foreach ($owners as $owner) {
                    $calendarId = (int) $owner->calendarid;
                    if ($key === null || $kind === null || ($kinds[$calendarId] ?? null) !== $kind->value) {
                        continue;
                    }
                    if ($this->apiIdFor($kind, $owner) === $key) {
                        $candidates[$calendarId] = strtolower((string) $owner->principaluri);
                    }
                }
                if (count($candidates) > 1 && $actor !== null) {
                    $candidates = array_filter($candidates, static fn (string $uri): bool => $uri === 'principals/'.$actor);
                }
                if (count($candidates) !== 1) {
                    $out[(string) $row->id] = null;

                    continue;
                }
                unset($data['actorUsername']);
                $facts = [...$data, 'internalCalendarId' => (int) array_key_first($candidates)];
                if ($actor !== null) {
                    $facts['actorUsername'] = $actor;
                }
                $out[(string) $row->id] = $facts;
            }
        }

        return $out;
    }

    private function apiIdFor(CollectionKind $kind, CalendarInstance $owner): string
    {
        return match ($kind) {
            CollectionKind::Notebook => $this->notebooks->apiIdForInstance($owner),
            CollectionKind::TaskList => $this->taskLists->apiIdForInstance($owner),
            default => $this->calendars->apiIdForInstance($owner),
        };
    }

    /**
     * Usernames by the display name a row stored: one user whose display
     * name it is; else the user whose username it is (a label falls back to
     * the username when the display name is empty). No single match: left out.
     *
     * @param  list<string>  $labels
     * @return array<string, string> username by label
     */
    private function usernamesByDisplayName(array $labels): array
    {
        $labels = array_values(array_unique(array_filter(array_map('trim', $labels), static fn (string $label): bool => $label !== '')));
        if ($labels === []) {
            return [];
        }
        /** @var array<string, list<string>> $byName */
        $byName = [];
        foreach (Principal::query()
            ->where('uri', 'like', 'principals/%')
            ->where('uri', 'not like', 'principals/groups/%')
            ->whereIn('displayname', $labels)
            ->get(['uri', 'displayname']) as $principal) {
            $username = self::usernameOf((string) $principal->uri);
            if ($username !== null) {
                $byName[trim((string) $principal->displayname)][] = $username;
            }
        }
        $out = [];
        $rest = [];
        foreach ($labels as $label) {
            $found = array_values(array_unique($byName[$label] ?? []));
            if (count($found) === 1) {
                $out[$label] = $found[0];
            } elseif ($found === []) {
                $rest[] = $label;
            }
        }
        if ($rest !== []) {
            foreach (Principal::query()
                ->whereIn('uri', array_map(static fn (string $label): string => 'principals/'.strtolower($label), $rest))
                ->get(['uri', 'displayname']) as $principal) {
                $username = self::usernameOf((string) $principal->uri);
                if ($username !== null && trim((string) $principal->displayname) === '') {
                    foreach ($rest as $label) {
                        if (strtolower($label) === $username) {
                            $out[$label] = $username;
                        }
                    }
                }
            }
        }

        return $out;
    }

    /**
     * Local usernames for calendar addresses (`mailto:`); groups and outside
     * addresses are left out.
     *
     * @param  list<string>  $addresses
     * @return array<string, string> username by address as given
     */
    private function usernamesForAddresses(array $addresses): array
    {
        if ($addresses === []) {
            return [];
        }
        $out = [];
        foreach ($this->addresses->principalUrisForMailtos($addresses) as $address => $uri) {
            $username = $uri === null ? null : self::usernameOf($uri);
            if ($username !== null) {
                $out[(string) $address] = $username;
            }
        }

        return $out;
    }

    private function firstEvent(?VCalendar $calendar): ?VEvent
    {
        if ($calendar === null) {
            return null;
        }
        $first = null;
        foreach ($calendar->select('VEVENT') as $event) {
            if (! $event instanceof VEvent) {
                continue;
            }
            if (! isset($event->{'RECURRENCE-ID'})) {
                return $event;
            }
            $first ??= $event;
        }

        return $first;
    }

    private function storageKey(mixed $virtualPath): ?string
    {
        if (! is_string($virtualPath) || trim($virtualPath) === '') {
            return null;
        }
        $key = $this->paths->virtualToStorageKey($virtualPath);

        return $key === '' ? null : $key;
    }

    private static function usernameOf(string $principalUri): ?string
    {
        if (! str_starts_with($principalUri, 'principals/')) {
            return null;
        }
        $username = strtolower(substr($principalUri, strlen('principals/')));

        return $username === '' || str_contains($username, '/') ? null : $username;
    }

    /** What follows $prefix in $value, when $value starts with it and something follows. */
    private static function after(string $value, string $prefix): ?string
    {
        if (! str_starts_with($value, $prefix)) {
            return null;
        }

        return self::nonEmpty(substr($value, strlen($prefix)));
    }

    private static function queryParam(string $url, string $name): ?string
    {
        $query = parse_url($url, PHP_URL_QUERY);
        if (! is_string($query) || $query === '') {
            return null;
        }
        parse_str($query, $params);

        return self::nonEmpty($params[$name] ?? null);
    }

    private static function nonEmpty(mixed $value): ?string
    {
        return is_string($value) && trim($value) !== '' ? trim($value) : null;
    }

    /**
     * @return array<string, mixed>
     */
    private static function dataOf(Notification $row): array
    {
        return is_array($row->data) ? $row->data : [];
    }
}
