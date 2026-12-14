<?php

declare(strict_types=1);

namespace App\Services\Chat;

use App\Dav\Server\WgwCalendarBackendFactory;
use App\Exceptions\ApiHttpException;
use App\Models\CalendarInstance;
use App\Models\ChatChannelMeta;
use App\Models\GroupMember;
use App\Models\Principal;
use App\Services\Admin\AdminConstants;
use App\Services\Calendars\CalDavCollections;
use App\Services\Calendars\CalendarCollectionAccess;
use App\Services\Calendars\CalendarMeetLinkHref;
use App\Services\Calendars\CalendarShareInvites;
use App\Services\Calendars\CollectionKind;
use App\Services\Calendars\UserCalendarCollectionsProvisioner;
use App\Services\Drive\DriveGroupResolver;
use App\Services\Guest\ExternalUserGate;
use App\Services\Projects\ProjectCollaboratorGrants;
use App\Services\Projects\ProjectDirectMessages;
use App\Services\Teams\TeamColleagues;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Collection as EloquentCollection;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Sabre\CalDAV\Xml\Property\SupportedCalendarComponentSet;
use Sabre\DAV\Exception\BadRequest;
use Sabre\DAV\PropPatch;
use Sabre\DAV\Sharing\Plugin as SharingPlugin;

/**
 * Chat channels are CalDAV VJOURNAL collections stored as CollectionKind::ChatChannel.
 * They share the collection model, sharing matrix, and changes feed Notes already uses.
 *
 * Differences from notebooks, by design:
 * - The stored kind separates chat from notebooks and docs thread pools. Sharee
 *   instances keep the owner's `chat-`/`dm-` uri so channel ids stay stable
 *   (Sabre mints a random UUID). Regression: ChatNotebookIsolationTest.
 * - kind/topic/room_code live in the chat_channel_meta side table.
 * - Channels are never DAV-visible (WgwCalendarBackend).
 */
final class ChatChannelRepository
{
    private const CALENDAR_COLOR_PROPERTY = '{http://apple.com/ns/ical/}calendar-color';

    public function __construct(
        private readonly DriveGroupResolver $groups,
        private readonly CalendarCollectionAccess $collectionAccess,
        private readonly CalendarShareInvites $shareInvites,
        private readonly UserCalendarCollectionsProvisioner $calendarCollectionsProvisioner,
        private readonly ChatUnreadCounter $unreadCounter,
        private readonly ChatGroupDefaultChannelProvisioner $groupDefaults,
        private readonly WgwCalendarBackendFactory $backends,
        private readonly CalDavCollections $collections,
        private readonly TeamColleagues $colleagues,
        private readonly ChatAttachmentFolders $attachmentFolders,
        private readonly ExternalUserGate $external,
        private readonly ProjectDirectMessages $projectDms,
        private readonly ProjectCollaboratorGrants $collaborations,
        private readonly ChatChannelIdAllocator $channelIds = new ChatChannelIdAllocator,
    ) {}

    /**
     * @return array{list: list<array<string, mixed>>}
     */
    public function list(string $username): array
    {
        $instances = $this->accessibleChatInstances($username);
        $metaByCalendar = $this->metaForInstances($instances);

        $list = [];
        foreach ($instances as $instance) {
            $list[] = $this->mapChannel(
                $username,
                $instance,
                $metaByCalendar[(int) $instance->calendarid] ?? null,
            );
        }

        return ['list' => $list];
    }

    /**
     * @return array<string, mixed>
     */
    public function show(string $username, string $channelId): array
    {
        $instance = $this->findAccessibleChannel($username, $channelId);
        if ($instance === null) {
            throw new ApiHttpException(404, 'Channel not found.', 'not_found');
        }

        return $this->mapChannel($username, $instance, $this->metaForCalendar((int) $instance->calendarid));
    }

    /**
     * @param  array<string, mixed>  $payload
     * @return array<string, mixed>
     */
    public function create(string $username, array $payload): array
    {
        $name = trim((string) ($payload['name'] ?? ''));
        if ($name === '') {
            throw new ApiHttpException(400, 'name is required.', 'bad_request');
        }
        $kind = (string) ($payload['kind'] ?? '');
        // DMs are never created here: openDm() provisions the deterministic
        // 2-person collection find-or-create (POST /chat/dms).
        if (! in_array($kind, [ChatChannelMeta::KIND_CHANNEL, ChatChannelMeta::KIND_MEETING], true)) {
            throw new ApiHttpException(400, 'kind must be channel or meeting.', 'invalidProperties', ['kind']);
        }

        $groupSlug = is_string($payload['groupSlug'] ?? null) ? (trim($payload['groupSlug']) ?: null) : null;
        $this->external->assertMayCreatePersonal($username, $groupSlug);
        $principalUri = $groupSlug !== null
            ? $this->teamPrincipalUri($username, $groupSlug, $kind)
            : $this->collections->principalUri($username);

        // Meetings are identified by the ad-hoc room code, never a name slug.
        // Channels keep the slug of the initial name (ChatChannelIdAllocator).
        $roomCode = $kind === ChatChannelMeta::KIND_MEETING
            ? ($this->guestRoomCodeFromPayload($payload, $kind) ?? $this->mintMeetRoomCode())
            : $this->guestRoomCodeFromPayload($payload, $kind);
        $uri = $kind === ChatChannelMeta::KIND_MEETING
            ? $this->meetingChannelUri((string) $roomCode)
            : $this->channelIds->allocate(
                isset($payload['id']) && is_string($payload['id']) ? $payload['id'] : null,
                $name,
                fn (string $id): bool => $this->findAccessibleChannel($username, $id) !== null,
            );

        $properties = [
            '{DAV:}displayname' => $name,
            '{urn:ietf:params:xml:ns:caldav}supported-calendar-component-set' => new SupportedCalendarComponentSet(['VJOURNAL']),
        ];
        if (isset($payload['color']) && is_string($payload['color']) && trim($payload['color']) !== '') {
            $properties[self::CALENDAR_COLOR_PROPERTY] = trim($payload['color']);
        }

        try {
            $this->backends->make()->createCollection(CollectionKind::ChatChannel, $principalUri, $uri, $properties);
        } catch (BadRequest $exception) {
            throw new ApiHttpException(400, $exception->getMessage(), 'invalidProperties');
        }

        $instance = $this->findChannelInstance($principalUri, $uri);
        if ($instance === null) {
            throw new ApiHttpException(500, 'Could not load created channel.', 'server_error');
        }

        $topic = isset($payload['topic']) && is_string($payload['topic']) && trim($payload['topic']) !== ''
            ? trim($payload['topic'])
            : null;
        $meta = ChatChannelMeta::query()->create([
            'calendarid' => (int) $instance->calendarid,
            'kind' => $kind,
            'topic' => $topic,
            'room_code' => $roomCode,
        ]);

        return $this->mapChannel($username, $instance, $meta);
    }

    /**
     * Find-or-create the 2-person DM channel with $target (POST /chat/dms).
     *
     * The collection uri is the deterministic, order-independent hash of both
     * usernames (ChatCollectionUris::dmUri), so either side opening the DM
     * lands on the same channel — idempotent by construction. The pair's
     * principal rows are locked inside the transaction so two concurrent
     * first-opens serialize instead of racing the uri-uniqueness check.
     *
     * @return array<string, mixed>
     */
    public function openDm(string $username, string $target): array
    {
        $caller = strtolower(trim($username));
        $peer = strtolower(trim($target));
        if ($peer === '' || str_contains($peer, '/')) {
            throw new ApiHttpException(400, 'principal must be a workspace username.', 'invalidProperties', ['principal']);
        }
        if ($peer === $caller) {
            throw new ApiHttpException(400, 'Cannot open a direct message with yourself.', 'invalidProperties', ['principal']);
        }
        // A collaborator from outside and a member of their Project's Team (#2841): the member
        // owns the collection and a grant opens it to the collaborator.
        $unknown = new ApiHttpException(400, 'Unknown or invalid DM principal.', 'invalidProperties', ['principal']);
        $pair = $this->projectDms->pairOf($caller, $peer);
        if ($pair !== null) {
            return $this->openProjectDm($caller, $peer, $pair);
        }
        // A guest without a Project has no DMs; a collaborator's other targets are unknown people.
        if ($this->external->isExternal($caller)) {
            if ($this->collaborations->grantsOf($caller) === []) {
                $this->external->assertNotExternal($caller, 'direct messages');
            }
            throw $unknown;
        }
        $peerPrincipal = Principal::forUsername($peer);
        if ($peerPrincipal === null || $this->external->isExternal($peer)) {
            throw $unknown;
        }
        // Someone outside the caller's Teams (admins included) answers like an unknown user.
        $this->colleagues->assertMayShareWith($caller, $peer, $unknown);

        $uri = ChatCollectionUris::dmUri($caller, $peer);

        return DB::connection('wgw')->transaction(function () use ($caller, $peer, $peerPrincipal, $uri): array {
            Principal::query()
                ->whereIn('uri', [$this->collections->principalUri($caller), $this->collections->principalUri($peer)])
                ->orderBy('uri')
                ->lockForUpdate()
                ->get();

            $existing = $this->findAccessibleChannel($caller, $uri);
            if ($existing !== null) {
                return $this->mapChannel($caller, $existing, $this->metaForCalendar((int) $existing->calendarid));
            }
            if (CalendarInstance::query()->where('uri', $uri)->exists()) {
                // Exists but is not accessible to the caller — a previous
                // provision was interrupted before sharing completed.
                throw new ApiHttpException(409, 'DM channel exists but is not accessible.', 'alreadyExists');
            }

            $callerPrincipalUri = $this->collections->principalUri($caller);
            $this->backends->make()->createCollection(CollectionKind::ChatChannel, $callerPrincipalUri, $uri, [
                '{DAV:}displayname' => trim((string) ($peerPrincipal->displayname ?? '')) ?: $peer,
                '{urn:ietf:params:xml:ns:caldav}supported-calendar-component-set' => new SupportedCalendarComponentSet(['VJOURNAL']),
            ]);
            $instance = $this->findChannelInstance($callerPrincipalUri, $uri);
            if ($instance === null) {
                throw new ApiHttpException(500, 'Could not load created DM channel.', 'server_error');
            }

            ChatChannelMeta::query()->create([
                'calendarid' => (int) $instance->calendarid,
                'kind' => ChatChannelMeta::KIND_DM,
            ]);

            // Both members write: the peer joins through the standard sharing
            // machinery (invite + normalized uri), exactly like channel sharees.
            $this->shareInvites->apply($instance, null, [$peer => ['mayWrite' => true]], $caller);
            $this->normalizeShareeInstanceUris($instance);
            $this->nameDmShareeInstancesAfterOwner($instance, $caller);

            $instance->refresh();

            return $this->mapChannel($caller, $instance, $this->metaForCalendar((int) $instance->calendarid));
        });
    }

    /**
     * The DM between a Team member and a Project collaborator. The collection is the member's own,
     * named after the collaborator; the grant opens it to the collaborator, whose view is named
     * after the member (see mapChannel).
     *
     * @param  array{member: string, collaborator: string}  $pair
     * @return array<string, mixed>
     */
    private function openProjectDm(string $caller, string $peer, array $pair): array
    {
        $uri = ChatCollectionUris::dmUri($caller, $peer);
        $member = $pair['member'];
        $collaborator = $pair['collaborator'];
        $memberPrincipalUri = $this->collections->principalUri($member);

        return DB::connection('wgw')->transaction(function () use ($caller, $uri, $member, $collaborator, $memberPrincipalUri): array {
            Principal::query()->where('uri', $memberPrincipalUri)->lockForUpdate()->get();

            $instance = $this->findChannelInstance($memberPrincipalUri, $uri);
            if ($instance === null) {
                $collaboratorPrincipal = Principal::forUsername($collaborator);
                $this->backends->make()->createCollection(CollectionKind::ChatChannel, $memberPrincipalUri, $uri, [
                    '{DAV:}displayname' => trim((string) $collaboratorPrincipal?->displayname) ?: $collaborator,
                    '{urn:ietf:params:xml:ns:caldav}supported-calendar-component-set' => new SupportedCalendarComponentSet(['VJOURNAL']),
                ]);
                $instance = $this->findChannelInstance($memberPrincipalUri, $uri);
                if ($instance === null) {
                    throw new ApiHttpException(500, 'Could not load created DM channel.', 'server_error');
                }
                ChatChannelMeta::query()->create([
                    'calendarid' => (int) $instance->calendarid,
                    'kind' => ChatChannelMeta::KIND_DM,
                ]);
            }
            $this->projectDms->open((int) $instance->calendarid, $member, $collaborator);

            $visible = $this->findAccessibleChannel($caller, $uri);
            if ($visible === null) {
                throw new ApiHttpException(409, 'DM channel exists but is not accessible.', 'alreadyExists');
            }

            return $this->mapChannel($caller, $visible, $this->metaForCalendar((int) $visible->calendarid));
        });
    }

    /**
     * @param  array<string, mixed>  $payload
     * @return array<string, mixed>
     */
    public function update(string $username, string $channelId, array $payload): array
    {
        $instance = $this->findAccessibleChannel($username, $channelId);
        if ($instance === null) {
            throw new ApiHttpException(404, 'Channel not found.', 'not_found');
        }
        $this->assertNotDm($instance, 'Direct message channels cannot be modified.');
        $this->assertNotGroupDefault($instance, 'Team default channels cannot be modified.');
        $groupSlug = $this->collections->groupSlugFromPrincipalUri((string) $instance->principaluri);

        // Sharees may only rename/recolor their own instance; topic lives in the
        // shared meta row, so it stays owner-side like shareWith and groupSlug.
        $this->collectionAccess->assertPatchAllowed(
            $instance,
            $payload,
            ['topic', 'shareWith', 'groupSlug'],
            'Sharees can only change their own channel name and color.',
        );

        $mutations = [];
        if (array_key_exists('name', $payload)) {
            $name = trim((string) $payload['name']);
            if ($name === '') {
                throw new ApiHttpException(400, 'name must not be empty.', 'invalidProperties');
            }
            $mutations['{DAV:}displayname'] = $name;
        }
        if (array_key_exists('color', $payload)) {
            $color = $payload['color'];
            $mutations[self::CALENDAR_COLOR_PROPERTY] = is_string($color) && trim($color) !== '' ? trim($color) : null;
        }
        if ($mutations !== []) {
            $propPatch = new PropPatch($mutations);
            $this->backends->calBackend()->updateCalendar($this->collections->backendId($instance), $propPatch);
            $propPatch->commit();
        }

        if (array_key_exists('topic', $payload)) {
            $topic = $payload['topic'];
            ChatChannelMeta::query()->updateOrCreate(
                ['calendarid' => (int) $instance->calendarid],
                ['topic' => is_string($topic) && trim($topic) !== '' ? trim($topic) : null],
            );
        }

        if (array_key_exists('shareWith', $payload)) {
            $this->shareInvites->apply($instance, $groupSlug, $payload['shareWith'], $username);
            $this->normalizeShareeInstanceUris($instance);
        }

        if (array_key_exists('groupSlug', $payload)) {
            $this->transferOwner($username, $instance, $groupSlug, $payload['groupSlug']);
        }

        $instance->refresh();

        return $this->mapChannel($username, $instance, $this->metaForCalendar((int) $instance->calendarid));
    }

    /**
     * @return array{ok: true}
     */
    public function delete(string $username, string $channelId): array
    {
        $instance = $this->findAccessibleChannel($username, $channelId);
        if ($instance === null) {
            throw new ApiHttpException(404, 'Channel not found.', 'not_found');
        }
        $this->assertNotDm($instance, 'Direct message channels cannot be deleted.');
        $this->assertNotGroupDefault($instance, 'Team default channels cannot be deleted.');
        if ($this->collectionAccess->dismissIfSharee($username, $instance)) {
            return ['ok' => true];
        }
        $this->collectionAccess->assertGroupOwnedDeleteAllowed($username, $instance, $this->isMeeting($instance));

        // Channel delete removes messages and images; chat_channel_meta cascades with it.
        $this->attachmentFolders->destroyForChannelBestEffort($instance);
        $this->backends->calBackend()->deleteCalendar($this->collections->backendId($instance));

        return ['ok' => true];
    }

    /**
     * Collection-level changes across all accessible channels, keyed by
     * channel uri. A user can have no channels, so the empty state `0:` is
     * a valid state here.
     *
     * @return array{oldState: string, newState: string, created: list<string>, updated: list<string>, destroyed: list<string>}
     */
    public function changes(string $username, ?string $since): array
    {
        return $this->collections->changes(
            $this->accessibleChatInstances($username),
            $since,
            static fn (CalendarInstance $instance): string => (string) $instance->uri,
        );
    }

    public function findAccessibleChannel(string $username, string $channelId): ?CalendarInstance
    {
        if (! ChatCollectionUris::isChatUri($channelId)) {
            return null;
        }

        // Personal instance: owner or (uri-normalized) sharee copy.
        $instance = $this->findChannelInstance($this->collections->principalUri($username), $channelId);
        if ($instance !== null) {
            // A dismissed share, or one hidden because the owner no longer shares a Team
            // with the viewer (a DM is hidden on both sides), answers like a missing channel.
            return $this->visibleOrNull($username, $instance);
        }

        foreach ($this->groups->allowedGroupSlugs($username) as $slug) {
            $instance = $this->findChannelInstance(AdminConstants::GROUP_PREFIX.$slug, $channelId);
            $instance = $instance === null ? null : $this->visibleOrNull($username, $instance);
            if ($instance !== null) {
                return $instance;
            }
        }

        return $this->collectionAccess->findThroughCollaboration($username, fn (string $uri): ?CalendarInstance => $this->findChannelInstance($uri, $channelId));
    }

    public function findAccessibleInstanceForCalendar(string $username, int $calendarId): ?CalendarInstance
    {
        return $this->accessibleChatInstances($username)
            ->first(fn (CalendarInstance $instance): bool => (int) $instance->calendarid === $calendarId);
    }

    /**
     * @return array<string, mixed>
     */
    public function mapChannel(string $username, CalendarInstance $instance, ?ChatChannelMeta $meta): array
    {
        $uri = (string) $instance->uri;
        $groupSlug = $this->collections->groupSlugFromPrincipalUri((string) $instance->principaluri);
        $isSharee = $this->shareInvites->isSharee($instance);
        $mayShare = $this->shareInvites->canShareAs($username, $instance, $groupSlug);
        $mayWrite = ! $this->shareInvites->isReadOnly($instance);

        $rights = match ((int) ($instance->access ?? SharingPlugin::ACCESS_SHAREDOWNER)) {
            SharingPlugin::ACCESS_READ => [
                'mayReadItems' => true,
                'mayWriteAll' => false,
                'mayWriteOwn' => false,
                'mayUpdatePrivate' => false,
                'mayRSVP' => false,
                'mayAdmin' => false,
                'mayDelete' => true,
                'mayShare' => false,
            ],
            SharingPlugin::ACCESS_READWRITE => [
                'mayReadItems' => true,
                'mayWriteAll' => true,
                'mayWriteOwn' => true,
                'mayUpdatePrivate' => true,
                'mayRSVP' => true,
                'mayAdmin' => false,
                'mayDelete' => true,
                'mayShare' => false,
            ],
            default => [
                'mayReadItems' => true,
                'mayWriteAll' => $mayWrite,
                'mayWriteOwn' => $mayWrite,
                'mayUpdatePrivate' => $mayWrite,
                'mayRSVP' => $mayWrite,
                'mayAdmin' => false,
                'mayDelete' => true,
                'mayShare' => $mayShare,
            ],
        };

        $kind = $meta->kind ?? ChatChannelMeta::KIND_CHANNEL;
        $isDefault = $meta?->default_for_group !== null;
        $rights['mayShare'] = $rights['mayShare'] && ! $isDefault;
        if ($isDefault || ! $this->collectionAccess->mayDeleteGroupOwned($username, $instance, $kind === ChatChannelMeta::KIND_MEETING)) {
            $rights['mayDelete'] = false;
        }
        $projectFields = $this->collectionAccess->projectFields($instance, $rights);
        $projectFields['myRights']['mayRename'] = $projectFields['myRights']['mayRename'] && ! $isDefault; // named for its Team
        $roster = $this->rosterUsernames($instance, $groupSlug);
        // The channel's readers: the presence mesh sends message previews to them only.
        $members = array_values(array_unique(array_map('strtolower', $roster)));
        sort($members);

        return [
            'id' => $uri,
            'name' => $this->channelName($username, $instance, $kind, $isSharee) ?: $uri,
            'color' => is_string($instance->calendarcolor) && trim($instance->calendarcolor) !== '' ? trim($instance->calendarcolor) : null,
            'kind' => $kind,
            'scope' => $groupSlug !== null ? 'group' : 'personal',
            'groupSlug' => $groupSlug,
            'shareWith' => $this->shareInvites->shareWithFor($username, $instance, $groupSlug),
            'isSharee' => $isSharee,
            ...$projectFields,
            'isDefault' => $isDefault,
            'topic' => $meta?->topic,
            'guestRoomCode' => $meta?->room_code,
            'dmPeer' => $kind === ChatChannelMeta::KIND_DM ? $this->dmPeerFromRoster($username, $roster) : null,
            'memberCount' => count($roster),
            'members' => $members,
            'unreadCount' => $this->unreadCounter->count($username, (int) $instance->calendarid),
        ];
    }

    /**
     * A DM a collaborator reached through a grant is the member's own collection, named after the
     * collaborator; the collaborator sees the owner's name instead.
     */
    private function channelName(string $username, CalendarInstance $instance, string $kind, bool $isSharee): string
    {
        $name = trim((string) ($instance->displayname ?? ''));
        $ownerUri = strtolower((string) $instance->principaluri);
        if ($kind !== ChatChannelMeta::KIND_DM || $isSharee || $ownerUri === strtolower($this->collections->principalUri($username))
            || str_starts_with($ownerUri, AdminConstants::GROUP_PREFIX)) {
            return $name;
        }
        $owner = substr($ownerUri, strlen('principals/'));

        return trim((string) Principal::forUsername($owner)?->displayname) ?: $owner;
    }

    /**
     * Channel-uri → synctoken map for the JMAP account-state codec fan-out
     * (mirror of NotebookRepository::notebookSyncTokens; chunk D).
     *
     * @return array<string, string>
     */
    public function channelSyncTokens(string $username): array
    {
        $tokens = [];
        foreach ($this->accessibleChatInstances($username) as $instance) {
            $tokens[(string) $instance->uri] = (string) (int) ($instance->calendar->synctoken ?? 1);
        }

        return $tokens;
    }

    /**
     * @return Collection<int, CalendarInstance>
     */
    public function accessibleChatInstances(string $username)
    {
        // Lazy ensure-on-read: every group the caller belongs to gets its
        // default channel here — covers REST list/changes and the JMAP
        // get/changes/state fan-out (they all funnel through this method), and
        // retro-fits pre-existing groups with zero admin migration. Same
        // pattern as the group calendar/notebook provisioning inside
        // CalendarCollectionAccess::provisionedGroupUris.
        $this->groupDefaults->ensureForGroupSlugs($this->groups->allowedGroupSlugs($username));

        return $this->collectionAccess
            ->accessibleInstances($username, CollectionKind::ChatChannel)
            ->values();
    }

    /**
     * Sabre's updateInvites mints a random UUID uri for new sharee instances.
     * Chat re-points them at the owner's `chat-`/`dm-` uri so the channel id is
     * identical for every member and URI-prefix discrimination (notebooks vs
     * chat, DAV hiding) holds on sharee copies too.
     */
    private function normalizeShareeInstanceUris(CalendarInstance $owner): void
    {
        CalendarInstance::query()
            ->where('calendarid', (int) $owner->calendarid)
            ->whereIn('access', [SharingPlugin::ACCESS_READ, SharingPlugin::ACCESS_READWRITE])
            ->where('uri', '!=', (string) $owner->uri)
            ->update(['uri' => (string) $owner->uri]);
    }

    private function transferOwner(
        string $username,
        CalendarInstance $instance,
        ?string $currentGroupSlug,
        mixed $requested,
    ): void {
        if ($this->shareInvites->isSharee($instance)) {
            throw new ApiHttpException(403, 'Sharees cannot change channel owner.', 'forbidden');
        }
        if (! $this->shareInvites->canShareAs($username, $instance, $currentGroupSlug)) {
            throw new ApiHttpException(403, 'Only channel administrators can change owner.', 'forbidden');
        }
        if ($requested !== null && ! is_string($requested)) {
            throw new ApiHttpException(400, 'groupSlug must be a string or null.', 'invalidProperties');
        }
        $newGroupSlug = is_string($requested) ? (trim($requested) ?: null) : null;
        if ($newGroupSlug === $currentGroupSlug) {
            return;
        }
        $this->collectionAccess->assertGroupOwnedTransferAllowed($username, $instance, $this->isMeeting($instance));
        $principalUri = $newGroupSlug === null
            ? $this->collections->principalUri($username)
            : $this->teamPrincipalUri($username, $newGroupSlug, $this->isMeeting($instance) ? ChatChannelMeta::KIND_MEETING : ChatChannelMeta::KIND_CHANNEL);

        $existing = $this->findChannelInstance($principalUri, (string) $instance->uri);
        if ($existing !== null && (int) $existing->id !== (int) $instance->id) {
            throw new ApiHttpException(409, 'Channel id already exists.', 'alreadyExists');
        }

        $fromPrincipalUri = (string) $instance->principaluri;
        $instance->principaluri = $principalUri;
        $instance->save();
        $this->attachmentFolders->relocateBestEffort((string) $instance->uri, $fromPrincipalUri, $principalUri);
    }

    private function meetingChannelUri(string $roomCode): string
    {
        $uri = ChatCollectionUris::PREFIX_CHANNEL.$roomCode;
        if (CalendarInstance::query()->where('uri', $uri)->exists()) {
            throw new ApiHttpException(409, 'Channel id already exists.', 'alreadyExists');
        }

        return $uri;
    }

    /**
     * Ad-hoc meeting id (`xxxx-xxxx-xxxx`). Same alphabet as the client
     * `createMeetRoomCode`, without ambiguous characters.
     */
    private function mintMeetRoomCode(): string
    {
        $alphabet = CalendarMeetLinkHref::ROOM_CODE_ALPHABET;
        $last = strlen($alphabet) - 1;
        for ($attempt = 0; $attempt < 8; $attempt++) {
            $raw = '';
            for ($i = 0; $i < 12; $i++) {
                $raw .= $alphabet[random_int(0, $last)];
            }
            $code = substr($raw, 0, 4).'-'.substr($raw, 4, 4).'-'.substr($raw, 8, 4);
            $uri = ChatCollectionUris::PREFIX_CHANNEL.$code;
            $codeTaken = ChatChannelMeta::query()->where('room_code', $code)->exists();
            $uriTaken = CalendarInstance::query()->where('uri', $uri)->exists();
            if (! $codeTaken && ! $uriTaken) {
                return $code;
            }
        }

        throw new ApiHttpException(500, 'Could not allocate a meeting id.', 'server_error');
    }

    /**
     * Ad-hoc meeting invite id shown at create time (`xxxx-xxxx-xxxx`).
     * Unique across meeting channels so guest knock stays on that room.
     *
     * @param  array<string, mixed>  $payload
     */
    private function guestRoomCodeFromPayload(array $payload, string $kind): ?string
    {
        if (! array_key_exists('guestRoomCode', $payload) || $payload['guestRoomCode'] === null) {
            return null;
        }
        $code = strtolower(trim((string) $payload['guestRoomCode']));
        if ($code === '') {
            return null;
        }
        if ($kind !== ChatChannelMeta::KIND_MEETING) {
            throw new ApiHttpException(
                400,
                'guestRoomCode is only valid for meeting channels.',
                'invalidProperties',
                ['guestRoomCode'],
            );
        }
        if (preg_match(CalendarMeetLinkHref::ROOM_CODE_PATTERN, $code) !== 1) {
            throw new ApiHttpException(
                400,
                'guestRoomCode must be an ad-hoc room code.',
                'invalidProperties',
                ['guestRoomCode'],
            );
        }
        if (ChatChannelMeta::query()->where('room_code', $code)->exists()) {
            throw new ApiHttpException(409, 'Meeting room code already exists.', 'alreadyExists');
        }

        return $code;
    }

    private function findChannelInstance(string $principalUri, string $channelUri): ?CalendarInstance
    {
        if (! ChatCollectionUris::isChatUri($channelUri)) {
            return null;
        }

        return $this->collections->findInstance(
            $principalUri,
            $channelUri,
            static fn (Builder $query) => $query->ofKind(CollectionKind::ChatChannel),
        );
    }

    private function visibleOrNull(string $username, CalendarInstance $instance): ?CalendarInstance
    {
        return $this->collectionAccess->withoutDismissedOrHidden($username, new EloquentCollection([$instance]))->first();
    }

    /**
     * DM channels are immutable through the generic channel endpoints: no
     * rename/recolor, no further sharing, no owner transfer, no delete (not
     * even sharee dismissal) — the collection exists exactly as provisioned
     * by openDm until an account-level cleanup removes it.
     */
    private function assertNotDm(CalendarInstance $instance, string $message): void
    {
        if (str_starts_with((string) $instance->uri, ChatCollectionUris::PREFIX_DM)) {
            throw new ApiHttpException(403, $message, 'forbidden');
        }
    }

    /**
     * Group default channels get the same immutability as DMs: no rename,
     * recolor, topic, extra shares, owner transfer, or delete for anyone —
     * admins included. The channel exists exactly as provisioned; its display
     * name tracks the group name (ChatGroupDefaultChannelProvisioner) and its
     * lifecycle is the group's (deleted with the group's DAV collections in
     * AdminGroupManagementService::delete).
     */
    private function assertNotGroupDefault(CalendarInstance $instance, string $message): void
    {
        $meta = $this->metaForCalendar((int) $instance->calendarid);
        if ($meta?->default_for_group !== null) {
            throw new ApiHttpException(403, $message, 'forbidden');
        }
    }

    /**
     * Distinct channel roster: owner side (group members or the personal
     * owner), a Project channel's collaborators (#2841), and sharees, group sharees expanded. The display roster keeps every grant;
     * `$visibleGrantsOnly` drops grants hidden by Epic #1915 (for notification recipients).
     *
     * @return list<string>
     */
    public function rosterUsernames(CalendarInstance $instance, ?string $_groupSlug = null, bool $visibleGrantsOnly = false): array
    {
        $ownerPrincipal = $this->ownerPrincipalUri($instance);
        $collaborators = $this->colleagues->projectAudienceForCalendar((int) $instance->calendarid)->collaborators();
        $usernames = array_fill_keys([
            ...$this->usernamesForPrincipalUri($ownerPrincipal),
            ...$collaborators,
            ...$this->collaborations->dmCollaboratorsOf((int) $instance->calendarid),
        ], true);

        foreach ($this->backends->calBackend()->getInvites($this->collections->backendId($instance)) as $sharee) {
            if ((int) $sharee->access === SharingPlugin::ACCESS_SHAREDOWNER || ! is_string($sharee->principal)) {
                continue;
            }
            if ($visibleGrantsOnly && ! $this->colleagues->grantIsVisible($ownerPrincipal, $sharee->principal)) {
                continue;
            }
            foreach ($this->usernamesForPrincipalUri($sharee->principal) as $username) {
                $usernames[$username] = true;
            }
        }

        return array_keys($usernames);
    }

    /**
     * @param  list<string>  $roster
     */
    private function dmPeerFromRoster(string $username, array $roster): ?string
    {
        foreach ($roster as $member) {
            if (strtolower($member) !== strtolower($username)) {
                return $member;
            }
        }

        return null;
    }

    /**
     * DM instances are named after the *other* member: the owner instance got
     * the peer's display name at create time; the sharee copy (Sabre names it
     * after the sharee) is re-pointed at the owner's display name here.
     */
    private function nameDmShareeInstancesAfterOwner(CalendarInstance $owner, string $ownerUsername): void
    {
        $ownerPrincipal = Principal::forUsername($ownerUsername);
        $ownerName = trim((string) ($ownerPrincipal->displayname ?? '')) ?: $ownerUsername;

        CalendarInstance::query()
            ->where('calendarid', (int) $owner->calendarid)
            ->where('id', '!=', (int) $owner->id)
            ->update(['displayname' => $ownerName]);
    }

    private function ownerPrincipalUri(CalendarInstance $instance): string
    {
        if (! $this->shareInvites->isSharee($instance)) {
            return (string) $instance->principaluri;
        }

        $owner = CalendarInstance::query()
            ->where('calendarid', (int) $instance->calendarid)
            ->where('access', SharingPlugin::ACCESS_SHAREDOWNER)
            ->first(['principaluri']);

        return (string) ($owner->principaluri ?? $instance->principaluri);
    }

    /**
     * @return list<string>
     */
    private function usernamesForPrincipalUri(string $principalUri): array
    {
        if (str_starts_with($principalUri, AdminConstants::GROUP_PREFIX)) {
            return array_values(GroupMember::query()
                ->join('principals as g', 'g.id', '=', 'groupmembers.principal_id')
                ->join('principals as m', 'm.id', '=', 'groupmembers.member_id')
                ->where('g.uri', $principalUri)
                ->pluck('m.uri')
                ->map(static fn (mixed $uri): string => str_replace('principals/', '', (string) $uri))
                ->all());
        }
        if (str_starts_with($principalUri, 'principals/')) {
            return [substr($principalUri, strlen('principals/'))];
        }

        return [];
    }

    /**
     * @param  iterable<CalendarInstance>  $instances
     * @return array<int, ChatChannelMeta>
     */
    private function metaForInstances(iterable $instances): array
    {
        $calendarIds = [];
        foreach ($instances as $instance) {
            $calendarIds[] = (int) $instance->calendarid;
        }
        if ($calendarIds === []) {
            return [];
        }

        $map = [];
        foreach (ChatChannelMeta::query()->whereIn('calendarid', $calendarIds)->get() as $meta) {
            $map[(int) $meta->calendarid] = $meta;
        }

        return $map;
    }

    private function teamPrincipalUri(string $username, string $groupSlug, string $kind): string
    {
        if (! in_array($groupSlug, $this->groups->allowedGroupSlugs($username), true)) {
            throw new ApiHttpException(403, 'Not a member of this team.', 'forbidden');
        }
        $this->collectionAccess->assertMayAddChannelToTeam($username, $groupSlug, $kind);
        $principalUri = AdminConstants::GROUP_PREFIX.$groupSlug;
        $group = Principal::query()->where('uri', $principalUri)->first(['uri', 'displayname']);
        if ($group === null) {
            throw new ApiHttpException(404, 'Team not found.', 'not_found');
        }
        $this->calendarCollectionsProvisioner->ensureForGroupPrincipal(
            (string) $group->uri,
            (string) ($group->displayname ?? $groupSlug),
        );

        return $principalUri;
    }

    private function isMeeting(CalendarInstance $instance): bool
    {
        return $this->metaForCalendar((int) $instance->calendarid)?->kind === ChatChannelMeta::KIND_MEETING;
    }

    private function metaForCalendar(int $calendarId): ?ChatChannelMeta
    {
        return ChatChannelMeta::query()->find($calendarId);
    }
}
