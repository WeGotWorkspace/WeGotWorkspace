<?php

declare(strict_types=1);

namespace App\Services\Chat;

use App\Dav\Server\WgwCalendarBackendFactory;
use App\Events\EventDispatch;
use App\Exceptions\ApiHttpException;
use App\Models\CalendarInstance;
use App\Models\CalendarObject;
use App\Models\ChatChannelMeta;
use App\Models\ChatReadMarker;
use App\Services\Admin\AdminConstants;
use App\Services\Calendars\CalendarCollectionAccess;
use App\Services\Chat\Conversion\ChatMessageJournalConverter;
use App\Services\LinkPreviews\LinkPreviewSnapshot;
use App\Services\Notify\ChatMentionedNotify;
use App\Services\Notify\NotificationProjects;
use App\Services\Threads\ThreadAuthorNames;
use App\Services\Threads\ThreadMentions;
use App\Services\Threads\ThreadReactions;
use DateTimeImmutable;
use DateTimeZone;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use PDOException;

/**
 * Chat messages as VJOURNAL objects in chat channel collections (Epic #701).
 *
 * Every mutation goes through the Sabre calendar backend so it surfaces in
 * `calendarchanges` — the changes feed is the sync contract, not an option.
 * Concurrency is semantic, not etag-based (no CRDT, no If-Match):
 * - create: append-only, client ULID => idempotent retry
 * - edit/delete: STRICTLY author-only => single writer, LWW by SEQUENCE
 * - reactions: (emoji, author) toggle, read-modify-write inside a DB
 *   transaction => concurrent toggles merge like an OR-set; SEQUENCE untouched
 *
 * Ordering source of truth is (created_ts, uid): the server-assigned DTSTAMP
 * with the ULID as tiebreak — the ULID alone is never the comparator.
 */
final class ChatMessageRepository
{
    public const DEFAULT_PAGE_SIZE = 50;

    public const MAX_PAGE_SIZE = 200;

    public const CHANGES_PAGE_SIZE = 200;

    public function __construct(
        private readonly WgwCalendarBackendFactory $backends,
        private readonly ChatChannelRepository $channels,
        private readonly ChatMessageJournalConverter $converter,
        private readonly ChatChangesFeed $changesFeed,
        private readonly CalendarCollectionAccess $collectionAccess,
        private readonly ChatAttachmentFolders $attachmentFolders,
        private readonly ChatMessagePreviews $previews,
        private readonly ChatFileAttachments $fileAttachments,
        private readonly ChatFileRefs $fileRefs,
        private readonly EventDispatch $eventDispatch = new EventDispatch([]),
    ) {}

    /**
     * Cursor-paged window ordered by (created_ts, uid) ascending.
     * `since`/`before` are message ULIDs (exclusive); without one the latest
     * window is returned. `cursor` is a `nextCursor` from an earlier page and
     * keeps that page's direction: older from the latest window or `before`,
     * newer from `since` (#3141). nextCursor is null when the window reached
     * the end in that direction; hasMore says the same, kept one release.
     *
     * @return array{list: list<array<string, mixed>>, nextCursor: string|null, hasMore: bool}
     */
    public function list(string $username, string $channelId, ?string $since, ?string $before, ?int $limit, ?string $cursor = null): array
    {
        $instance = $this->requireChannel($username, $channelId);
        if (count(array_filter([$since, $before, $cursor], fn ($value) => $value !== null)) > 1) {
            throw new ApiHttpException(400, 'Use one of since, before or cursor.', 'bad_request');
        }
        if ($cursor !== null) {
            [$direction, $messageId] = self::decodeCursor($cursor);
            $since = $direction === 'newer' ? $messageId : null;
            $before = $direction === 'older' ? $messageId : null;
        }
        $pageSize = min(max($limit ?? self::DEFAULT_PAGE_SIZE, 1), self::MAX_PAGE_SIZE);

        $messages = $this->sortedChannelMessages($instance);

        $direction = $since !== null ? 'newer' : 'older';
        if ($since !== null) {
            $position = $this->cursorPosition($messages, $since);
            $window = array_slice($messages, $position + 1, $pageSize);
            $hasMore = count($messages) - ($position + 1) > $pageSize;
        } elseif ($before !== null) {
            $position = $this->cursorPosition($messages, $before);
            $start = max(0, $position - $pageSize);
            $window = array_slice($messages, $start, $position - $start);
            $hasMore = $start > 0;
        } else {
            $window = array_slice($messages, -$pageSize);
            $hasMore = count($messages) > $pageSize;
        }
        $edge = $direction === 'newer' ? end($window) : reset($window);
        $nextCursor = $hasMore && is_array($edge) && is_string($edge['id'] ?? null)
            ? self::encodeCursor($direction, $edge['id'])
            : null;

        return [
            'list' => $this->presentMessages($window, $messages, (string) $instance->uri, $username),
            'nextCursor' => $nextCursor,
            'hasMore' => $hasMore,
        ];
    }

    private static function encodeCursor(string $direction, string $messageId): string
    {
        return rtrim(strtr(base64_encode($direction.':'.$messageId), '+/', '-_'), '=');
    }

    /**
     * @return array{0: 'older'|'newer', 1: string}
     */
    private static function decodeCursor(string $cursor): array
    {
        $decoded = base64_decode(strtr($cursor, '-_', '+/'), true);
        if (is_string($decoded) && preg_match('/^(older|newer):([0-9A-Za-z]{26})$/', $decoded, $match) === 1) {
            return [$match[1] === 'newer' ? 'newer' : 'older', $match[2]];
        }

        throw new ApiHttpException(400, 'cursor is not a cursor from this list.', 'bad_request');
    }

    /**
     * Every message in one channel, presented — the JMAP ChatMessage/get
     * `ids: null` path (the bound check lives in the method handler).
     *
     * @return list<array<string, mixed>>
     */
    public function listAll(string $username, string $channelId): array
    {
        $instance = $this->requireChannel($username, $channelId);
        $messages = $this->sortedChannelMessages($instance);

        return $this->presentMessages($messages, $messages, (string) $instance->uri, $username);
    }

    /**
     * Batch lookup by message id across accessible channels — the JMAP
     * ChatMessage/get explicit-ids path. Groups by channel so the reply-count
     * scan runs once per channel, not once per id.
     *
     * @param  list<string>  $ids
     * @return array{list: list<array<string, mixed>>, notFound: list<string>}
     */
    public function getByIds(string $username, array $ids): array
    {
        /** @var array<int, CalendarInstance> $instances */
        $instances = [];
        /** @var array<int, list<string>> $uidsByCalendar */
        $uidsByCalendar = [];
        $notFound = [];
        foreach ($ids as $id) {
            $located = $this->locateMessage($username, $id);
            if ($located === null) {
                $notFound[] = $id;

                continue;
            }
            [$object, $instance] = $located;
            $calendarId = (int) $instance->calendarid;
            $instances[$calendarId] = $instance;
            $uidsByCalendar[$calendarId][] = (string) $object->uid;
        }

        $list = [];
        foreach ($uidsByCalendar as $calendarId => $uids) {
            $instance = $instances[$calendarId];
            $all = $this->sortedChannelMessages($instance);
            $wanted = array_flip($uids);
            $window = array_values(array_filter(
                $all,
                static fn (array $message): bool => isset($wanted[(string) ($message['id'] ?? '')]),
            ));
            array_push($list, ...$this->presentMessages($window, $all, (string) $instance->uri, $username));
        }

        return ['list' => $list, 'notFound' => $notFound];
    }

    /**
     * Body may be empty only when the message carries images (#2495) or Drive
     * files (#1625). Grants named on `files` are written in the same
     * transaction as the message; the Drive notices and the chat push go out
     * after it commits, so a failed write sends neither.
     *
     * @param  array{id: string, body: string, parentId?: string|null, mentions?: mixed, attachments?: list<array{nodeId: string, name?: string}>, files?: list<array{nodeId: string, grants?: list<array<string, mixed>>}>, previewIds?: list<string>}  $payload
     * @return array{message: array<string, mixed>, created: bool}
     */
    public function create(string $username, string $channelId, array $payload): array
    {
        $instance = $this->requireChannel($username, $channelId);
        $this->collectionAccess->assertCollectionWritable($instance, 'This channel is read-only.');

        $uid = ChatMessageJournalConverter::normalizeUlid((string) $payload['id']);
        $body = (string) $payload['body'];
        $refs = $this->uniqueAttachmentRefs($payload['attachments'] ?? []);
        $fileItems = $payload['files'] ?? [];
        if (trim($body) === '' && $refs === [] && $fileItems === []) {
            throw new ApiHttpException(400, 'body is required.', 'bad_request');
        }
        $this->converter->assertBodySize($body);

        // Idempotent create: the same ULID replayed into the same channel
        // returns the existing message instead of failing the retry.
        $existing = $this->findObjectByUid((int) $instance->calendarid, $uid);
        if ($existing !== null) {
            return ['message' => $this->presentSingle($existing, $instance, $username), 'created' => false];
        }
        $uid = $this->uidForNewMessage($username, $uid);

        $parentId = null;
        if (is_string($payload['parentId'] ?? null) && $payload['parentId'] !== '') {
            $parentId = ChatMessageJournalConverter::normalizeUlid($payload['parentId']);
            $parent = $this->findObjectByUid((int) $instance->calendarid, $parentId);
            if ($parent === null) {
                throw new ApiHttpException(400, 'parentId does not reference a message in this channel.', 'invalidProperties', ['parentId']);
            }
        }

        $attachments = $this->attachmentFolders->resolve($instance, $refs);
        $prepared = $this->fileAttachments->prepare($instance, $username, $fileItems, count($attachments));
        $mentions = $this->normalizeMentions($payload['mentions'] ?? null);
        $previews = $this->previews->forNewMessage($username, $payload['previewIds'] ?? [], $body);
        $ics = $this->converter->toIcs([
            'id' => $uid,
            'body' => $body,
            'author' => $username,
            'parentId' => $parentId,
            'mentions' => $mentions,
            'attachments' => $attachments,
            'files' => $prepared['refs'],
            'previews' => $previews,
        ], new DateTimeImmutable('now', new DateTimeZone('UTC')));

        try {
            [$object, $notices] = DB::connection('wgw')->transaction(function () use ($instance, $username, $uid, $ics, $prepared): array {
                $notices = $this->fileAttachments->applyGrants($username, $prepared);
                try {
                    // A savepoint: a lost insert race must leave the transaction usable
                    // (Postgres aborts it) so the winner can be looked up.
                    DB::connection('wgw')->transaction(fn () => $this->backends->calBackend()->createCalendarObject(
                        [(int) $instance->calendarid, (int) $instance->id],
                        $uid.'.ics',
                        $ics,
                    ));
                } catch (QueryException|PDOException $exception) {
                    // Unique (calendarid, uid): a concurrent replay of the same ULID may have lost
                    // the race. Abort the outer transaction so the grants are undone too; the
                    // winner is looked up here and again once the abort is done, because a
                    // snapshot read can miss a row another request just committed.
                    throw new ChatCreateRaceLost($this->findObjectByUid((int) $instance->calendarid, $uid), $exception);
                }
                $object = $this->findObjectByUid((int) $instance->calendarid, $uid);
                if ($object === null) {
                    throw new ApiHttpException(500, 'Could not load created message.', 'server_error');
                }

                return [$object, $notices];
            });
        } catch (ChatCreateRaceLost $lost) {
            $winner = $lost->winner ?? $this->findObjectByUid((int) $instance->calendarid, $uid);
            if ($winner === null) {
                throw $lost->failure;
            }

            return ['message' => $this->presentSingle($winner, $instance, $username), 'created' => false];
        }

        $this->previews->markUsed($previews);
        $this->fileAttachments->sendNotices($username, $notices);
        $this->notifyMessageCreate($instance, $username, $body, $uid, $mentions, count($attachments), count($prepared['refs']));

        return ['message' => $this->presentSingle($object, $instance, $username), 'created' => true];
    }

    /**
     * Author body edit — STRICTLY author-only; bumps SEQUENCE.
     *
     * @return array<string, mixed>
     */
    public function edit(string $username, string $messageId, string $body): array
    {
        $located = $this->locateMessage($username, $messageId);
        if ($located === null) {
            throw new ApiHttpException(404, 'Message not found.', 'not_found');
        }
        [$object, $instance] = $located;
        $this->collectionAccess->assertCollectionWritable($instance, 'This channel is read-only.');
        $message = $this->converter->fromObject($object, (string) $instance->uri);
        $this->assertAuthor($message, $username, 'Only the author can edit a message.');
        if (($message['deletedAt'] ?? null) !== null) {
            throw new ApiHttpException(400, 'Cannot edit a deleted message.', 'bad_request');
        }

        $ics = $this->converter->applyEdit(
            $this->rawIcs($object),
            $body,
            new DateTimeImmutable('now', new DateTimeZone('UTC')),
        );
        $previews = LinkPreviewSnapshot::sanitizeList($message['previews'] ?? []);
        $kept = ChatMessagePreviews::keptAfterEdit($previews, $body);
        if (count($kept) !== count($previews)) {
            $ics = $this->converter->applyPreviews($ics, $kept);
        }
        $this->backends->calBackend()->updateCalendarObject(
            [(int) $instance->calendarid, (int) $instance->id],
            (string) $object->uri,
            $ics,
        );

        $fresh = $object->fresh();

        // The row was just written; fresh() is null only if it disappeared.
        return $this->presentSingle($fresh instanceof CalendarObject ? $fresh : $object, $instance, $username);
    }

    /**
     * Author-only idempotent delete tombstone (STATUS:CANCELLED) — the object
     * stays in place so threads keep integrity and the tombstone travels
     * through the changes feed as a normal modification.
     *
     * @return array{ok: true}
     */
    public function delete(string $username, string $messageId): array
    {
        $located = $this->locateMessage($username, $messageId);
        if ($located === null) {
            throw new ApiHttpException(404, 'Message not found.', 'not_found');
        }
        [$object, $instance] = $located;
        $this->collectionAccess->assertCollectionWritable($instance, 'This channel is read-only.');
        $message = $this->converter->fromObject($object, (string) $instance->uri);
        $this->assertAuthor($message, $username, 'Only the author can delete a message.');
        if (($message['deletedAt'] ?? null) !== null) {
            return ['ok' => true];
        }

        $ics = $this->converter->applyTombstone(
            $this->rawIcs($object),
            new DateTimeImmutable('now', new DateTimeZone('UTC')),
        );
        $this->backends->calBackend()->updateCalendarObject(
            [(int) $instance->calendarid, (int) $instance->id],
            (string) $object->uri,
            $ics,
        );
        $this->attachmentFolders->deleteFilesBestEffort($instance, $this->attachmentsOnlyOn($instance, $message));

        return ['ok' => true];
    }

    /**
     * (emoji, author) set toggle. Read-modify-write inside a transaction with
     * a row lock on the calendarobjects row, so concurrent toggles from
     * different users merge like an OR-set. Never touches SEQUENCE.
     *
     * @return array<string, mixed>
     */
    public function toggleReaction(string $username, string $messageId, string $emoji): array
    {
        $emoji = trim($emoji);
        if ($emoji === '') {
            throw new ApiHttpException(400, 'emoji is required.', 'bad_request');
        }
        $located = $this->locateMessage($username, $messageId);
        if ($located === null) {
            throw new ApiHttpException(404, 'Message not found.', 'not_found');
        }
        [$object, $instance] = $located;
        $this->collectionAccess->assertCollectionWritable($instance, 'This channel is read-only.');

        DB::connection('wgw')->transaction(function () use ($object, $instance, $username, $emoji): void {
            $locked = CalendarObject::query()->whereKey((int) $object->id)->lockForUpdate()->firstOrFail();
            $message = $this->converter->fromObject($locked, (string) $instance->uri);
            if (($message['deletedAt'] ?? null) !== null) {
                throw new ApiHttpException(400, 'Cannot react to a deleted message.', 'bad_request');
            }

            $reactions = ThreadReactions::toggle($message['reactions'] ?? [], $emoji, $username);
            $ics = $this->converter->applyReactions($this->rawIcs($locked), $reactions);
            $this->backends->calBackend()->updateCalendarObject(
                [(int) $instance->calendarid, (int) $instance->id],
                (string) $locked->uri,
                $ics,
            );
        });

        $fresh = $object->fresh();

        // The row was just written; fresh() is null only if it disappeared.
        return $this->presentSingle($fresh instanceof CalendarObject ? $fresh : $object, $instance, $username);
    }

    /**
     * Object-level sync for one channel — same feed NoteRepository::changes
     * reads, but with honest hasMoreChanges at chat volume (ChatChangesFeed).
     *
     * @return array{oldState: string, newState: string, created: list<string>, updated: list<string>, destroyed: list<string>, hasMoreChanges: bool}
     */
    public function changes(string $username, string $channelId, ?string $since): array
    {
        $instance = $this->requireChannel($username, $channelId);

        return $this->changesFeed->changes($instance, $since, self::CHANGES_PAGE_SIZE);
    }

    /**
     * @return array{ok: true}
     */
    public function putReadMarker(string $username, string $channelId, string $lastReadTs, string $lastReadUid): array
    {
        $instance = $this->requireChannel($username, $channelId);
        try {
            $timestamp = (new DateTimeImmutable($lastReadTs))->getTimestamp();
        } catch (\Throwable) {
            throw new ApiHttpException(400, 'lastReadTs must be a UTC date-time.', 'invalidProperties', ['lastReadTs']);
        }
        $uid = ChatMessageJournalConverter::normalizeUlid($lastReadUid);

        ChatReadMarker::query()->updateOrCreate(
            ['username' => $username, 'calendarid' => (int) $instance->calendarid],
            ['last_read_ts' => $timestamp, 'last_read_uid' => $uid],
        );

        return ['ok' => true];
    }

    private function requireChannel(string $username, string $channelId): CalendarInstance
    {
        $instance = $this->channels->findAccessibleChannel($username, $channelId);
        if ($instance === null) {
            throw new ApiHttpException(404, 'Channel not found.', 'not_found');
        }

        return $instance;
    }

    /**
     * Message ids stay unique across every VJOURNAL: edits, deletes and
     * reactions find a message by id alone. An id a message the caller can
     * see already has is a 409. An id only objects out of the caller's reach
     * use is not kept: the message gets a fresh ULID, and the response
     * carries it, so the answer never depends on what the caller cannot see.
     */
    private function uidForNewMessage(string $username, string $uid): string
    {
        $calendarIds = CalendarObject::query()
            ->where('uid', $uid)
            ->where('componenttype', 'VJOURNAL')
            ->pluck('calendarid');
        foreach ($calendarIds as $calendarId) {
            if ($this->channels->findAccessibleInstanceForCalendar($username, (int) $calendarId) !== null) {
                throw new ApiHttpException(409, 'A message with this id already exists.', 'alreadyExists');
            }
        }

        return $calendarIds->isEmpty() ? $uid : (string) Str::ulid();
    }

    /**
     * @return array{0: CalendarObject, 1: CalendarInstance}|null
     */
    private function locateMessage(string $username, string $messageId): ?array
    {
        $objects = CalendarObject::query()
            ->where('uid', $messageId)
            ->where('componenttype', 'VJOURNAL')
            ->get();

        foreach ($objects as $object) {
            $instance = $this->channels->findAccessibleInstanceForCalendar($username, (int) $object->calendarid);
            if ($instance !== null) {
                return [$object, $instance];
            }
        }

        return null;
    }

    /**
     * @param  array<string, mixed>  $message
     */
    private function assertAuthor(array $message, string $username, string $error): void
    {
        if (($message['authorId'] ?? '') !== $username) {
            throw new ApiHttpException(403, $error, 'forbidden');
        }
    }

    /**
     * All channel messages converted and sorted by (created_ts, uid) — the
     * fixed-width UTC format sorts lexicographically in chronological order.
     *
     * @return list<array<string, mixed>>
     */
    private function sortedChannelMessages(CalendarInstance $instance): array
    {
        $messages = [];
        $objects = CalendarObject::query()
            ->where('calendarid', (int) $instance->calendarid)
            ->where('componenttype', 'VJOURNAL')
            ->get();
        foreach ($objects as $object) {
            $messages[] = $this->converter->fromObject($object, (string) $instance->uri);
        }
        usort($messages, static function (array $a, array $b): int {
            return [(string) ($a['createdAt'] ?? ''), (string) ($a['id'] ?? '')]
                <=> [(string) ($b['createdAt'] ?? ''), (string) ($b['id'] ?? '')];
        });

        return $messages;
    }

    /**
     * @param  list<array<string, mixed>>  $messages
     */
    private function cursorPosition(array $messages, string $cursor): int
    {
        $uid = ChatMessageJournalConverter::normalizeUlid($cursor);
        foreach ($messages as $index => $message) {
            if (($message['id'] ?? null) === $uid) {
                return $index;
            }
        }

        throw new ApiHttpException(400, 'Unknown cursor message id.', 'bad_request');
    }

    /**
     * @return array<string, mixed>
     */
    private function presentSingle(CalendarObject $object, CalendarInstance $instance, string $reader): array
    {
        $all = $this->sortedChannelMessages($instance);
        $message = $this->converter->fromObject($object, (string) $instance->uri);

        return $this->presentMessages([$message], $all, (string) $instance->uri, $reader)[0];
    }

    /**
     * Contract shape: replyCount is derived from the live thread (children
     * that are not tombstones), authorName from the principal directory,
     * mentions from persisted X-WGW-MENTIONS, files computed for `$reader`
     * (open or unavailable, #1625) and previews from
     * X-WGW-PREVIEWS (both empty when absent).
     *
     * @param  list<array<string, mixed>>  $window
     * @param  list<array<string, mixed>>  $all
     * @return list<array<string, mixed>>
     */
    private function presentMessages(array $window, array $all, string $channelId, string $reader): array
    {
        $replyCounts = [];
        foreach ($all as $message) {
            $parentId = $message['parentId'] ?? null;
            if (is_string($parentId) && $parentId !== '' && ($message['deletedAt'] ?? null) === null) {
                $replyCounts[$parentId] = ($replyCounts[$parentId] ?? 0) + 1;
            }
        }

        $names = ThreadAuthorNames::lookup(array_values(array_unique(array_map(
            static fn (array $message): string => (string) ($message['authorId'] ?? ''),
            $window,
        ))));

        $nodeIds = [];
        foreach ($window as $message) {
            $ids = [];
            foreach (is_array($message['files'] ?? null) ? $message['files'] : [] as $nodeId) {
                $ids[] = (string) $nodeId;
            }
            $nodeIds[] = $ids;
        }
        $fileRefs = $this->fileRefs->forReader($reader, $nodeIds);

        $presented = [];
        foreach ($window as $index => $message) {
            $authorId = (string) ($message['authorId'] ?? '');
            $presented[] = [
                'id' => (string) $message['id'],
                'channelId' => $channelId,
                'authorId' => $authorId,
                'authorName' => $names[$authorId] ?? $authorId,
                'body' => (string) ($message['body'] ?? ''),
                'createdAt' => (string) ($message['createdAt'] ?? ''),
                'editedAt' => $message['editedAt'] ?? null,
                'deletedAt' => $message['deletedAt'] ?? null,
                'parentId' => $message['parentId'] ?? null,
                'replyCount' => $replyCounts[(string) $message['id']] ?? 0,
                'reactions' => $message['reactions'] ?? [],
                'mentions' => is_array($message['mentions'] ?? null) ? $message['mentions'] : [],
                'attachments' => is_array($message['attachments'] ?? null) ? $message['attachments'] : [],
                'files' => $fileRefs[$index],
                'previews' => is_array($message['previews'] ?? null) ? $message['previews'] : [],
            ];
        }

        return $presented;
    }

    /**
     * @param  list<array{id: string, displayName: string}>  $mentions
     */
    private function notifyMessageCreate(
        CalendarInstance $instance,
        string $authorUsername,
        string $body,
        string $messageUid,
        array $mentions,
        int $attachmentCount,
        int $fileCount = 0,
    ): void {
        $roster = $this->channels->rosterUsernames($instance, null, true);
        $rosterSet = [];
        foreach ($roster as $username) {
            $rosterSet[strtolower($username)] = strtolower($username);
        }
        $mentioned = [];
        foreach ($mentions as $mention) {
            $id = strtolower(trim((string) $mention['id']));
            if ($id === '' || $id === strtolower($authorUsername) || ! isset($rosterSet[$id])) {
                continue;
            }
            $mentioned[$id] = $id;
        }
        $postedRecipients = array_values(array_filter(
            array_values($rosterSet),
            static fn (string $username): bool => ! isset($mentioned[$username]),
        ));
        $postedData = $this->messagePostedNotifyData($instance, $authorUsername, $body, $messageUid, $attachmentCount, $fileCount);
        if ($postedRecipients !== []) {
            $this->eventDispatch->fireMutation(
                $authorUsername,
                'chat',
                'message_posted',
                (string) $instance->uri,
                [
                    'recipients' => $postedRecipients,
                    ...app(NotificationProjects::class)->scopeForCollection((int) $instance->calendarid),
                    ...$postedData,
                ],
            );
        }
        if ($mentioned !== []) {
            $this->eventDispatch->fireMutation(
                $authorUsername,
                'chat',
                ChatMentionedNotify::ACTION,
                (string) $instance->uri,
                [
                    'recipients' => array_values($mentioned),
                    ...app(NotificationProjects::class)->scopeForCollection((int) $instance->calendarid),
                    ...ChatMentionedNotify::eventData(
                        (string) $instance->uri,
                        (string) $postedData['channelKind'],
                        (string) $postedData['channelName'],
                        $authorUsername,
                        (string) $postedData['actor'],
                        $body,
                        $messageUid,
                        array_values($mentioned),
                        $attachmentCount,
                        $fileCount,
                    ),
                    'channelScope' => $postedData['channelScope'],
                ],
            );
        }
    }

    /**
     * @return list<array{id: string, displayName: string}>
     */
    private function normalizeMentions(mixed $raw): array
    {
        // The server names who is mentioned; a client-sent displayName is ignored (#2173).
        return ThreadMentions::resolve($raw);
    }

    /**
     * @return array{
     *     actor: string,
     *     actorUsername: string,
     *     channelKind: string,
     *     channelName: string,
     *     channelUri: string,
     *     snippet: string,
     *     attachmentCount: int,
     *     fileCount: int,
     *     isDm: bool,
     *     navigate: string,
     *     tag: string,
     *     channelScope: string
     * }
     */
    private function messagePostedNotifyData(
        CalendarInstance $instance,
        string $authorUsername,
        string $body,
        string $messageUid,
        int $attachmentCount,
        int $fileCount = 0,
    ): array {
        $kind = ChatChannelMeta::query()
            ->where('calendarid', (int) $instance->calendarid)
            ->value('kind');
        $kind = is_string($kind) && $kind !== '' ? $kind : ChatChannelMeta::KIND_CHANNEL;
        $displayNames = ThreadAuthorNames::lookup([$authorUsername]);

        $scope = str_starts_with((string) $instance->principaluri, AdminConstants::GROUP_PREFIX) ? 'group' : 'personal';

        return [...ChatMessagePostedNotify::eventData(
            (string) $instance->uri,
            $kind,
            trim((string) ($instance->displayname ?? '')),
            $authorUsername,
            $displayNames[$authorUsername] ?? $authorUsername,
            $body,
            $messageUid,
            $attachmentCount,
            $fileCount,
        ), 'channelScope' => $scope];
    }

    /**
     * Node ids of a message's images that no other live message in the
     * channel shows, so deleting one message never breaks another (#2495).
     *
     * @param  array<string, mixed>  $message
     * @return list<string>
     */
    private function attachmentsOnlyOn(CalendarInstance $instance, array $message): array
    {
        $own = array_column(is_array($message['attachments'] ?? null) ? $message['attachments'] : [], 'nodeId');
        if ($own === []) {
            return [];
        }
        $elsewhere = [];
        foreach ($this->sortedChannelMessages($instance) as $other) {
            if (($other['id'] ?? null) !== ($message['id'] ?? null)) {
                array_push($elsewhere, ...array_column($other['attachments'] ?? [], 'nodeId'));
            }
        }

        return array_values(array_diff(array_map('strval', $own), $elsewhere));
    }

    /**
     * Duplicate node ids collapse to one; the first ref's name wins.
     *
     * @param  list<array{nodeId: string, name?: string}>  $refs
     * @return list<array{nodeId: string, name?: string}>
     */
    private function uniqueAttachmentRefs(array $refs): array
    {
        $unique = [];
        foreach ($refs as $ref) {
            $unique[$ref['nodeId']] ??= $ref;
        }

        return array_values($unique);
    }

    private function findObjectByUid(int $calendarId, string $uid): ?CalendarObject
    {
        return CalendarObject::query()
            ->where('calendarid', $calendarId)
            ->where('uid', $uid)
            ->first();
    }

    private function rawIcs(CalendarObject $object): string
    {
        return is_string($object->calendardata) ? $object->calendardata : (string) $object->calendardata;
    }
}
