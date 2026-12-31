<?php

declare(strict_types=1);

namespace App\Services\Docs;

use App\Dav\Server\WgwCalendarBackendFactory;
use App\Exceptions\ApiHttpException;
use App\Models\CalendarChange;
use App\Models\CalendarInstance;
use App\Models\CalendarObject;
use App\Models\DocsThreadIndex;
use App\Services\Calendars\CalDavCollections;
use App\Services\Docs\Conversion\DocsThreadJournalConverter;
use App\Services\Drive\DriveShareAuthorizer;
use App\Services\Notify\DocsThreadActivityNotify;
use App\Services\Threads\ThreadAuthorNames;
use App\Services\Threads\ThreadReactions;
use App\Services\VObject\VJournalUidGuard;
use DateTimeImmutable;
use DateTimeZone;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;
use PDOException;

/**
 * Docs comment + suggestion threads as VJOURNAL objects in a hidden owner pool.
 *
 * Mutations go through the Sabre calendar backend so they surface in
 * calendarchanges. ACL is DriveShareAuthorizer only — no calendar share roster.
 */
final class DocsThreadRepository
{
    public const CHANGES_PAGE_SIZE = 200;

    public function __construct(
        private readonly WgwCalendarBackendFactory $backends,
        private readonly CalDavCollections $collections,
        private readonly DocsThreadJournalConverter $converter,
        private readonly DocsThreadPoolProvisioner $pools,
        private readonly DocsThreadEventEmitter $events,
        private readonly DriveShareAuthorizer $authorizer,
        private readonly DocsThreadDocAccess $docs,
        private readonly VJournalUidGuard $uidGuard,
    ) {}

    /**
     * @param  array{username: string, role: string}  $principal
     * @return array{list: list<array<string, mixed>>}
     */
    public function list(array $principal, string $path): array
    {
        $path = $this->docs->requireReadable($path, $principal);
        $instance = $this->pools->findPool(DocsThreadCollectionUris::ownerPrincipalUri($path));
        if ($instance === null) {
            return ['list' => []];
        }

        return ['list' => $this->assembleThreads($instance, $path)];
    }

    /**
     * How many messages (roots and their replies) {@see list()} would return for a document,
     * without reading or converting them (ThreadEntry/queryChanges `total`, #3224).
     *
     * @param  array{username: string, role: string}  $principal
     */
    public function messageCount(array $principal, string $path): int
    {
        $path = $this->docs->requireReadable($path, $principal);
        $instance = $this->pools->findPool(DocsThreadCollectionUris::ownerPrincipalUri($path));
        if ($instance === null) {
            return 0;
        }
        $calendarId = (int) $instance->calendarid;
        $rows = DocsThreadIndex::query()->where('calendarid', $calendarId)->where('doc_path', $path)->get(['uid', 'parent_uid'])->all();
        if ($rows === []) {
            return 0;
        }
        // As assembleThreads: only stored objects, and only replies whose root is listed. Replies are
        // grouped by the index column parent_uid, where assembleThreads reads the ICS parentId;
        // reply() writes both from the same root uid, and this count assumes they agree.
        $stored = array_fill_keys(CalendarObject::query()
            ->where('calendarid', $calendarId)
            ->whereIn('uid', array_map(static fn (DocsThreadIndex $row): string => (string) $row->uid, $rows))
            ->pluck('uid')
            ->map('strval')
            ->all(), true);
        $roots = [];
        foreach ($rows as $row) {
            if (isset($stored[(string) $row->uid]) && ($row->parent_uid === null || $row->parent_uid === '')) {
                $roots[(string) $row->uid] = true;
            }
        }
        $count = count($roots);
        foreach ($rows as $row) {
            if (isset($stored[(string) $row->uid]) && $row->parent_uid !== null && isset($roots[(string) $row->parent_uid])) {
                $count++;
            }
        }

        return $count;
    }

    /**
     * @param  array{username: string, role: string}  $principal
     * @param  array<string, mixed>  $payload
     * @return array{thread: array<string, mixed>, created: bool}
     */
    public function create(array $principal, string $path, array $payload): array
    {
        $path = $this->docs->requireCommentable($path, $principal);
        $kind = (string) ($payload['kind'] ?? '');
        if (! in_array($kind, [DocsThreadJournalConverter::KIND_COMMENT, DocsThreadJournalConverter::KIND_SUGGESTION], true)) {
            throw new ApiHttpException(400, 'kind must be comment or suggestion.', 'invalidProperties', ['kind']);
        }
        $changeId = isset($payload['changeId']) && is_string($payload['changeId']) && $payload['changeId'] !== ''
            ? $payload['changeId']
            : null;
        if ($kind === DocsThreadJournalConverter::KIND_SUGGESTION && $changeId === null) {
            throw new ApiHttpException(400, 'changeId is required for suggestion threads.', 'invalidProperties', ['changeId']);
        }

        $uid = DocsThreadJournalConverter::normalizeUlid((string) ($payload['id'] ?? ''));
        $body = (string) ($payload['body'] ?? '');
        if (trim($body) === '' && $kind !== DocsThreadJournalConverter::KIND_SUGGESTION) {
            throw new ApiHttpException(400, 'body is required.', 'bad_request');
        }
        $this->converter->assertBodySize($body);

        $instance = $this->pools->ensureForOwner(DocsThreadCollectionUris::ownerPrincipalUri($path));
        $ics = $this->converter->toIcs([
            'id' => $uid,
            'body' => $body,
            'author' => $principal['username'],
            'docPath' => $path,
            'kind' => $kind,
            'changeId' => $changeId,
            'anchorText' => is_string($payload['anchorText'] ?? null) ? (string) $payload['anchorText'] : '',
            'anchorFrom' => is_int($payload['anchorFrom'] ?? null) ? $payload['anchorFrom'] : null,
            'anchorTo' => is_int($payload['anchorTo'] ?? null) ? $payload['anchorTo'] : null,
            'anchorOccurrence' => is_int($payload['anchorOccurrence'] ?? null) ? $payload['anchorOccurrence'] : null,
        ], new DateTimeImmutable('now', new DateTimeZone('UTC')));

        // One root per change: after a move the client derives another id for it.
        $existingRoot = $kind === DocsThreadJournalConverter::KIND_SUGGESTION ? fn (): ?string => $this->suggestionRootUid($instance, $path, (string) $changeId) : null;
        $existingUid = $this->insertOnce($instance, $uid, $ics, 'A thread with this id already exists.', [
            'doc_path' => $path,
            'kind' => $kind,
            'parent_uid' => null,
            'change_id' => $changeId,
        ], $existingRoot);
        $created = $existingUid === null;
        $uid = $existingUid ?? $uid;
        if ($created) {
            if (trim($body) !== '') {
                $mentions = DocsThreadActivityNotify::mentionUsernamesFromBody($body);
                $this->events->posted(
                    $kind,
                    $path,
                    $uid,
                    $uid,
                    $principal['username'],
                    false,
                    [$principal['username']],
                    [],
                    $mentions,
                );
            }
        }

        return ['thread' => $this->presentThread($instance, $path, $uid), 'created' => $created];
    }

    /**
     * @param  array{username: string, role: string}  $principal
     * @param  array{id: string, body: string}  $payload
     * @return array<string, mixed>
     */
    public function reply(array $principal, string $path, string $threadId, array $payload): array
    {
        $path = $this->docs->requireCommentable($path, $principal);
        $rootUid = DocsThreadJournalConverter::normalizeUlid($threadId);
        $instance = $this->requirePoolForPath($path);
        $root = $this->requireRootOnPath($instance, $path, $rootUid);

        $uid = DocsThreadJournalConverter::normalizeUlid((string) $payload['id']);
        $body = (string) $payload['body'];
        if (trim($body) === '') {
            throw new ApiHttpException(400, 'body is required.', 'bad_request');
        }
        $this->converter->assertBodySize($body);

        $ics = $this->converter->toIcs([
            'id' => $uid,
            'body' => $body,
            'author' => $principal['username'],
            'docPath' => $path,
            'parentId' => $rootUid,
        ], new DateTimeImmutable('now', new DateTimeZone('UTC')));

        $created = $this->insertOnce($instance, $uid, $ics, 'A message with this id already exists.', [
            'doc_path' => $path,
            'kind' => DocsThreadIndex::KIND_REPLY,
            'parent_uid' => $rootUid,
            'change_id' => null,
        ]) === null;
        if ($created) {
            $kind = (string) ($root['kind'] ?? DocsThreadJournalConverter::KIND_COMMENT);
            $participants = $this->threadParticipantUsernames($instance, $path, $rootUid);
            $this->events->posted(
                $kind,
                $path,
                $rootUid,
                $uid,
                $principal['username'],
                true,
                $participants,
                $this->threadMentionUsernames($instance, $path, $rootUid),
                DocsThreadActivityNotify::mentionUsernamesFromBody($body),
            );
        }

        return $this->presentThread($instance, $path, $rootUid);
    }

    /**
     * @param  array{username: string, role: string}  $principal
     * @return array<string, mixed>
     */
    public function toggleReaction(array $principal, string $path, string $threadId, string $emoji): array
    {
        $path = $this->docs->requireCommentable($path, $principal);
        $emoji = trim($emoji);
        if ($emoji === '') {
            throw new ApiHttpException(400, 'emoji is required.', 'bad_request');
        }
        $rootUid = DocsThreadJournalConverter::normalizeUlid($threadId);
        $instance = $this->requirePoolForPath($path);
        $this->requireRootOnPath($instance, $path, $rootUid);
        $object = $this->findObjectByUid((int) $instance->calendarid, $rootUid);
        if ($object === null) {
            throw new ApiHttpException(404, 'Thread not found.', 'not_found');
        }

        DB::connection('wgw')->transaction(function () use ($object, $instance, $principal, $emoji): void {
            $locked = CalendarObject::query()->whereKey((int) $object->id)->lockForUpdate()->firstOrFail();
            $message = $this->converter->fromObject($locked);
            $reactions = ThreadReactions::toggle($message['reactions'] ?? [], $emoji, $principal['username']);
            $ics = $this->converter->applyReactions($this->rawIcs($locked), $reactions);
            $this->backends->calBackend()->updateCalendarObject(
                $this->collections->backendId($instance),
                (string) $locked->uri,
                $ics,
            );
        });

        return $this->presentThread($instance, $path, $rootUid);
    }

    /**
     * @param  array{username: string, role: string}  $principal
     * @param  array{resolved?: bool, archived?: bool, changeId?: string, anchorText?: string|null, anchorFrom?: int|null, anchorTo?: int|null}  $payload
     * @return array<string, mixed>
     */
    public function patch(array $principal, string $path, string $threadId, array $payload): array
    {
        $path = $this->docs->requireCommentable($path, $principal);
        $instance = $this->requirePoolForPath($path);

        $changeId = isset($payload['changeId']) && $payload['changeId'] !== ''
            ? $payload['changeId']
            : null;
        $rootUid = $changeId !== null
            ? ($this->suggestionRootUid($instance, $path, $changeId) ?? throw new ApiHttpException(404, 'Thread not found.', 'not_found'))
            : DocsThreadJournalConverter::normalizeUlid($threadId);
        $root = $this->requireRootOnPath($instance, $path, $rootUid);
        if (strtolower(trim((string) ($root['authorId'] ?? ''))) !== strtolower(trim($principal['username']))
            && ! $this->authorizer->effectiveRights($path, $principal)['mayEditContent']) {
            throw new ApiHttpException(403, 'Access denied for this path.', 'forbidden');
        }
        $object = $this->findObjectByUid((int) $instance->calendarid, $rootUid)
            ?? throw new ApiHttpException(404, 'Thread not found.', 'not_found');

        $ics = $this->rawIcs($object);
        if (array_key_exists('resolved', $payload)) {
            $ics = $this->converter->applyResolved($ics, (bool) $payload['resolved']);
        }
        if (array_key_exists('archived', $payload)) {
            if (($root['kind'] ?? '') !== DocsThreadJournalConverter::KIND_SUGGESTION && (bool) $payload['archived'] === true) {
                throw new ApiHttpException(400, 'Only suggestion threads can be archived.', 'bad_request');
            }
            $ics = $this->converter->applyArchived($ics, (bool) $payload['archived']);
        }
        if (
            array_key_exists('anchorText', $payload)
            || array_key_exists('anchorFrom', $payload)
            || array_key_exists('anchorTo', $payload)
        ) {
            $ics = $this->converter->applyAnchors($ics, [
                'anchorText' => is_string($payload['anchorText'] ?? null) ? $payload['anchorText'] : null,
                'anchorFrom' => is_int($payload['anchorFrom'] ?? null) ? $payload['anchorFrom'] : null,
                'anchorTo' => is_int($payload['anchorTo'] ?? null) ? $payload['anchorTo'] : null,
            ]);
        }
        $this->backends->calBackend()->updateCalendarObject(
            $this->collections->backendId($instance),
            (string) $object->uri,
            $ics,
        );

        return $this->presentThread($instance, $path, $rootUid);
    }

    /**
     * Archive every non-archived suggestion root whose changeId is not in $activeChangeIds.
     *
     * Each orphan calls patch(), which re-runs assembleThreads(), so many
     * orphans on one path is ~O(n²). Fine at normal Doc size.
     *
     * @param  array{username: string, role: string}  $principal
     * @param  list<string>  $activeChangeIds
     */
    public function archiveOrphanSuggestions(array $principal, string $path, array $activeChangeIds): void
    {
        $path = $this->docs->requireCommentable($path, $principal);
        $instance = $this->pools->findPool(DocsThreadCollectionUris::ownerPrincipalUri($path));
        if ($instance === null) {
            return;
        }
        $active = array_fill_keys($activeChangeIds, true);
        foreach ($this->assembleThreads($instance, $path) as $thread) {
            if (($thread['kind'] ?? '') !== DocsThreadJournalConverter::KIND_SUGGESTION) {
                continue;
            }
            if (($thread['archived'] ?? false) === true) {
                continue;
            }
            $changeId = $thread['changeId'] ?? null;
            if (! is_string($changeId) || $changeId === '' || isset($active[$changeId])) {
                continue;
            }
            $this->patch($principal, $path, (string) $thread['id'], ['archived' => true]);
        }
    }

    /**
     * @param  array{username: string, role: string}  $principal
     * @return array{oldState: string, newState: string, created: list<string>, updated: list<string>, destroyed: list<string>, hasMoreChanges: bool}
     */
    public function changes(array $principal, string $path, ?string $since): array
    {
        $path = $this->docs->requireReadable($path, $principal);
        $instance = $this->pools->findPool(DocsThreadCollectionUris::ownerPrincipalUri($path));
        if ($instance === null) {
            return [
                'oldState' => ($since === null || $since === '') ? '0' : $since,
                'newState' => '0',
                'created' => [],
                'updated' => [],
                'destroyed' => [],
                'hasMoreChanges' => false,
            ];
        }

        $syncToken = $this->normalizeSyncToken($since);
        if ($syncToken === null) {
            // Falsy token = Sabre initial sync: the current token, no rows.
            $changes = $this->backends->calBackend()->getChangesForCalendar(
                $this->collections->backendId($instance),
                '0',
                1,
                self::CHANGES_PAGE_SIZE,
            );
            if ($changes === null) {
                throw new ApiHttpException(400, 'Sync state is invalid or expired.', 'cannotCalculateChanges');
            }
        } else {
            $changes = $this->changePage((int) $instance->calendarid, $syncToken);
        }

        $onPath = $this->uidsOnPath((int) $instance->calendarid, $path);

        return [
            'oldState' => ($since === null || $since === '') ? '0' : $since,
            'newState' => (string) $changes['syncToken'],
            'created' => $this->filterUidsForPath((int) $instance->calendarid, $changes['added'] ?? [], $onPath),
            'updated' => $this->filterUidsForPath((int) $instance->calendarid, $changes['modified'] ?? [], $onPath),
            'destroyed' => array_values(array_filter(
                $this->destroyedUids($changes['deleted'] ?? []),
                static fn (string $uid): bool => isset($onPath[$uid]),
            )),
            'hasMoreChanges' => ($changes['result_truncated'] ?? false) === true,
        ];
    }

    /**
     * One page of the pool's calendarchanges rows from $syncToken. Pages by raw row, not by distinct uri
     * as Sabre does: a uri repeated within the page would otherwise hide that rows remain, and the
     * resume token would skip them. The token is the last returned row + 1; the last operation per uri wins.
     *
     * @return array{syncToken: int, added: list<string>, modified: list<string>, deleted: list<string>, result_truncated: bool}
     */
    private function changePage(int $calendarId, int $syncToken): array
    {
        $rows = CalendarChange::query()
            ->where('calendarid', $calendarId)
            ->where('synctoken', '>=', $syncToken)
            ->orderBy('synctoken')
            ->orderBy('id')
            ->limit(self::CHANGES_PAGE_SIZE + 1)
            ->get(['uri', 'operation', 'synctoken']);

        $truncated = $rows->count() > self::CHANGES_PAGE_SIZE;
        $page = $truncated ? $rows->take(self::CHANGES_PAGE_SIZE) : $rows;

        $last = [];
        $token = $syncToken;
        foreach ($page as $row) {
            $uri = (string) $row->uri;
            unset($last[$uri]);
            $last[$uri] = (int) $row->operation;
            $token = max($token, (int) $row->synctoken + 1);
        }

        $result = ['syncToken' => $token, 'added' => [], 'modified' => [], 'deleted' => [], 'result_truncated' => $truncated];
        foreach ($last as $uri => $operation) {
            match ($operation) {
                1 => $result['added'][] = (string) $uri,
                2 => $result['modified'][] = (string) $uri,
                3 => $result['deleted'][] = (string) $uri,
                default => null,
            };
        }

        return $result;
    }

    private function requirePoolForPath(string $path): CalendarInstance
    {
        $instance = $this->pools->findPool(DocsThreadCollectionUris::ownerPrincipalUri($path));
        if ($instance === null) {
            throw new ApiHttpException(404, 'Thread not found.', 'not_found');
        }

        return $instance;
    }

    /**
     * @return array<string, mixed>
     */
    private function requireRootOnPath(CalendarInstance $instance, string $path, string $rootUid): array
    {
        $object = $this->findObjectByUid((int) $instance->calendarid, $rootUid);
        if ($object === null) {
            throw new ApiHttpException(404, 'Thread not found.', 'not_found');
        }
        $message = $this->converter->fromObject($object);
        if (($message['parentId'] ?? null) !== null) {
            throw new ApiHttpException(400, 'Replies cannot be used as thread roots.', 'bad_request');
        }
        if (($message['docPath'] ?? '') !== $path) {
            throw new ApiHttpException(404, 'Thread not found.', 'not_found');
        }

        return $message;
    }

    /** The suggestion root (never a comment) for $changeId on $path, archived or not. Locks the rows it reads. */
    private function suggestionRootUid(CalendarInstance $instance, string $path, string $changeId): ?string
    {
        $uid = DocsThreadIndex::query()
            ->where(['calendarid' => (int) $instance->calendarid, 'doc_path' => $path, 'change_id' => $changeId])
            ->where('kind', DocsThreadJournalConverter::KIND_SUGGESTION)
            ->whereNull('parent_uid')
            ->orderBy('id')
            ->lockForUpdate()
            ->value('uid');

        return $uid === null ? null : (string) $uid;
    }

    /**
     * @return list<array<string, mixed>>
     */
    private function assembleThreads(CalendarInstance $instance, string $path): array
    {
        $uids = DocsThreadIndex::query()
            ->where('calendarid', (int) $instance->calendarid)
            ->where('doc_path', $path)
            ->pluck('uid')
            ->all();
        if ($uids === []) {
            return [];
        }

        $messages = [];
        $objects = CalendarObject::query()
            ->where('calendarid', (int) $instance->calendarid)
            ->whereIn('uid', $uids)
            ->get();
        foreach ($objects as $object) {
            $messages[] = $this->converter->fromObject($object);
        }

        $repliesByParent = [];
        $roots = [];
        foreach ($messages as $message) {
            $parentId = $message['parentId'] ?? null;
            if (is_string($parentId) && $parentId !== '') {
                $repliesByParent[$parentId][] = $message;

                continue;
            }
            $roots[] = $message;
        }

        $names = ThreadAuthorNames::lookup(array_values(array_unique(array_filter(array_map(
            static fn (array $message): string => (string) ($message['authorId'] ?? ''),
            $messages,
        )))));

        $threads = [];
        foreach ($roots as $root) {
            $kind = (string) ($root['kind'] ?? DocsThreadJournalConverter::KIND_COMMENT);
            $archived = (bool) ($root['archived'] ?? false);
            $rootId = (string) $root['id'];
            $children = $repliesByParent[$rootId] ?? [];
            usort($children, static function (array $a, array $b): int {
                return [(string) ($a['createdAt'] ?? ''), (string) ($a['id'] ?? '')]
                    <=> [(string) ($b['createdAt'] ?? ''), (string) ($b['id'] ?? '')];
            });
            $authorId = (string) ($root['authorId'] ?? '');
            $messagesOut = [
                $this->presentMessage($root, $names),
                ...array_map(fn (array $reply): array => $this->presentMessage($reply, $names), $children),
            ];
            $reactions = [];
            foreach ($root['reactions'] ?? [] as $reaction) {
                $reactions[] = [
                    'emoji' => (string) ($reaction['emoji'] ?? ''),
                    'userIds' => array_values(array_map('strval', $reaction['authors'] ?? [])),
                ];
            }
            $threads[] = [
                'id' => $rootId,
                'kind' => $kind,
                'path' => $path,
                'changeId' => $kind === DocsThreadJournalConverter::KIND_SUGGESTION
                    ? ($root['changeId'] ?? null)
                    : null,
                'anchorText' => (string) ($root['anchorText'] ?? ''),
                'anchorFrom' => $root['anchorFrom'] ?? null,
                'anchorTo' => $root['anchorTo'] ?? null,
                'anchorOccurrence' => $root['anchorOccurrence'] ?? null,
                'createdAt' => (string) ($root['createdAt'] ?? ''),
                'createdBy' => [
                    'id' => $authorId,
                    'name' => $names[$authorId] ?? $authorId,
                ],
                'resolved' => (bool) ($root['resolved'] ?? false),
                'archived' => $archived,
                'messages' => $messagesOut,
                'reactions' => $reactions,
            ];
        }
        usort($threads, static function (array $a, array $b): int {
            return [(string) $a['createdAt'], (string) $a['id']]
                <=> [(string) $b['createdAt'], (string) $b['id']];
        });

        return $threads;
    }

    /**
     * @return array<string, mixed>
     */
    private function presentThread(CalendarInstance $instance, string $path, string $rootUid): array
    {
        foreach ($this->assembleThreads($instance, $path) as $thread) {
            if (($thread['id'] ?? '') === $rootUid) {
                return $thread;
            }
        }

        throw new ApiHttpException(404, 'Thread not found.', 'not_found');
    }

    /**
     * Root author + reply authors for the thread (actor filtered later by NotifyListener).
     *
     * @return list<string>
     */
    private function threadParticipantUsernames(CalendarInstance $instance, string $path, string $rootUid): array
    {
        $out = [];
        foreach ($this->threadMessages($instance, $path, $rootUid) as $message) {
            $author = strtolower(trim((string) ($message['authorId'] ?? '')));
            if ($author !== '') {
                $out[$author] = $author;
            }
        }

        return array_values($out);
    }

    /**
     * @-tokens already present in any message body of the thread (auto-subscribe).
     *
     * @return list<string>
     */
    private function threadMentionUsernames(CalendarInstance $instance, string $path, string $rootUid): array
    {
        $out = [];
        foreach ($this->threadMessages($instance, $path, $rootUid) as $message) {
            foreach (DocsThreadActivityNotify::mentionUsernamesFromBody((string) ($message['body'] ?? '')) as $username) {
                $out[$username] = $username;
            }
        }

        return array_values($out);
    }

    /**
     * @return list<array<string, mixed>>
     */
    private function threadMessages(CalendarInstance $instance, string $path, string $rootUid): array
    {
        foreach ($this->assembleThreads($instance, $path) as $thread) {
            if (($thread['id'] ?? '') !== $rootUid) {
                continue;
            }
            $messages = [];
            foreach ($thread['messages'] ?? [] as $presented) {
                if (! is_array($presented)) {
                    continue;
                }
                $messages[] = [
                    'authorId' => (string) (($presented['author']['id'] ?? '') ?: ''),
                    'body' => (string) ($presented['body'] ?? ''),
                ];
            }

            return $messages;
        }

        return [];
    }

    /**
     * @param  array<string, mixed>  $message
     * @param  array<string, string>  $names
     * @return array<string, mixed>
     */
    private function presentMessage(array $message, array $names): array
    {
        $authorId = (string) ($message['authorId'] ?? '');

        return [
            'id' => (string) ($message['id'] ?? ''),
            'body' => (string) ($message['body'] ?? ''),
            'createdAt' => (string) ($message['createdAt'] ?? ''),
            'author' => [
                'id' => $authorId,
                'name' => $names[$authorId] ?? $authorId,
            ],
        ];
    }

    /**
     * All or nothing: the UID checks, the VJOURNAL and its index row commit
     * together. Null when it stored the thread, else the UID already there:
     * this one in this pool (a replay) or the root $existingRoot finds.
     * Callers fire events only after this returns, so after the commit.
     *
     * @param  array{doc_path: string, kind: string, parent_uid: string|null, change_id: string|null}  $index
     */
    private function insertOnce(CalendarInstance $instance, string $uid, string $ics, string $conflict, array $index, ?\Closure $existingRoot = null): ?string
    {
        $calendarId = (int) $instance->calendarid;
        try {
            return DB::connection('wgw')->transaction(function () use ($instance, $calendarId, $uid, $ics, $conflict, $index, $existingRoot): ?string {
                // Concurrent creates of a new UID can deadlock on MySQL; the retry
                // (attempts: 3) then sees the winner's row and replays.
                $this->uidGuard->assertAvailable($uid, $conflict, $calendarId);
                $existing = $this->findObjectByUid($calendarId, $uid) !== null ? $uid : $existingRoot?->__invoke();
                if ($existing !== null) {
                    return $existing;
                }
                $this->backends->calBackend()->createCalendarObject($this->collections->backendId($instance), $uid.'.ics', $ics);
                DocsThreadIndex::query()->create(['calendarid' => $calendarId, 'uid' => $uid, ...$index]);

                return null;
            }, 3);
        } catch (QueryException|PDOException $exception) {
            // A duplicate in this pool means a concurrent create already stored the thread: replay.
            $existing = $this->findObjectByUid($calendarId, $uid) !== null ? $uid : $existingRoot?->__invoke();
            if ($existing !== null) {
                return $existing;
            }
            VJournalUidGuard::throwIfUniqueViolation($exception, $conflict);
            throw $exception;
        }
    }

    private function findObjectByUid(int $calendarId, string $uid): ?CalendarObject
    {
        return CalendarObject::query()
            ->where('calendarid', $calendarId)
            ->where('uid', $uid)
            ->first();
    }

    /**
     * @return array<string, true>
     */
    private function uidsOnPath(int $calendarId, string $path): array
    {
        $map = [];
        foreach (DocsThreadIndex::query()->where('calendarid', $calendarId)->where('doc_path', $path)->pluck('uid') as $uid) {
            $map[(string) $uid] = true;
        }

        return $map;
    }

    /**
     * @param  list<string>  $uris
     * @param  array<string, true>  $onPath
     * @return list<string>
     */
    private function filterUidsForPath(int $calendarId, array $uris, array $onPath): array
    {
        $uids = [];
        foreach ($uris as $uri) {
            $uri = (string) $uri;
            if ($uri === '') {
                continue;
            }
            $object = CalendarObject::query()
                ->where('calendarid', $calendarId)
                ->where('uri', $uri)
                ->first(['uid']);
            if ($object === null || ! is_string($object->uid) || $object->uid === '') {
                continue;
            }
            if (isset($onPath[(string) $object->uid])) {
                $uids[] = (string) $object->uid;
            }
        }

        return $uids;
    }

    /**
     * @param  list<string>  $uris
     * @return list<string>
     */
    private function destroyedUids(array $uris): array
    {
        $uids = [];
        foreach ($uris as $uri) {
            $uri = (string) $uri;
            if ($uri === '') {
                continue;
            }
            $uids[] = str_ends_with($uri, '.ics') ? substr($uri, 0, -4) : $uri;
        }

        return array_values(array_unique($uids));
    }

    private function normalizeSyncToken(?string $since): ?int
    {
        if ($since === null || $since === '' || $since === '0') {
            return null;
        }
        if (! ctype_digit($since)) {
            throw new ApiHttpException(400, 'Sync state is invalid or expired.', 'cannotCalculateChanges');
        }

        return (int) $since;
    }

    private function rawIcs(CalendarObject $object): string
    {
        return is_string($object->calendardata) ? $object->calendardata : (string) $object->calendardata;
    }
}
