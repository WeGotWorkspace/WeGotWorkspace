<?php

declare(strict_types=1);

namespace App\Services\Notes;

use App\Dav\Server\WgwCalendarBackendFactory;
use App\Events\EventDispatch;
use App\Exceptions\ApiHttpException;
use App\Models\Calendar;
use App\Models\CalendarInstance;
use App\Models\Principal;
use App\Services\Admin\AdminConstants;
use App\Services\Calendars\CalDavCollections;
use App\Services\Calendars\CalendarCollectionAccess;
use App\Services\Calendars\CalendarCollectionUris;
use App\Services\Calendars\CalendarShareInvites;
use App\Services\Calendars\CollectionKind;
use App\Services\Calendars\UserCalendarCollectionsProvisioner;
use App\Services\Drive\DriveGroupResolver;
use App\Services\Guest\ExternalUserGate;
use App\Services\Notify\CollectionSharedNotify;
use App\Services\Notify\NotificationProjects;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Sabre\CalDAV\Plugin as CalDAVPlugin;
use Sabre\CalDAV\Xml\Property\SupportedCalendarComponentSet;
use Sabre\DAV\Exception\BadRequest;
use Sabre\DAV\PropPatch;
use Sabre\DAV\Sharing\Plugin as SharingPlugin;

final class NotebookRepository
{
    private const CALENDAR_COLOR_PROPERTY = '{http://apple.com/ns/ical/}calendar-color';

    public function __construct(
        private readonly UserCalendarCollectionsProvisioner $calendarCollectionsProvisioner,
        private readonly DriveGroupResolver $groups,
        private readonly CalendarCollectionAccess $collectionAccess,
        private readonly CalendarShareInvites $shareInvites,
        private readonly WgwCalendarBackendFactory $backends,
        private readonly CalDavCollections $collections,
        private readonly NotebookNotesRelocation $notesRelocation,
        private readonly ExternalUserGate $external,
        private readonly EventDispatch $eventDispatch = new EventDispatch([]),
    ) {}

    /** @return array<mixed> */
    public function list(string $username): array
    {
        $this->calendarCollectionsProvisioner->ensureForPrincipal($this->collections->principalUri($username));

        $instances = $this->accessibleNotebookInstances($username);
        $lists = $instances
            ->map(function (CalendarInstance $instance) use ($username): array {
                $groupSlug = $this->collections->groupSlugFromPrincipalUri((string) $instance->principaluri);

                return $this->mapNotebook($username, $instance, $groupSlug);
            })
            ->values()
            ->all();

        return ['list' => $lists];
    }

    /** @return array<mixed> */
    public function show(string $username, string $notebookId): array
    {
        $instance = $this->findAccessibleNotebook($username, $notebookId);
        if ($instance === null) {
            throw new ApiHttpException(404, 'Notebook not found.', 'not_found');
        }

        $groupSlug = CalendarCollectionUris::parseGroupNotebookApiId($notebookId)
            ?? $this->collections->groupSlugFromPrincipalUri((string) $instance->principaluri);

        return $this->mapNotebook($username, $instance, $groupSlug);
    }

    /**
     * @param  array<string, mixed>  $payload
     * @return array<mixed>
     */
    public function create(string $username, array $payload): array
    {
        return $this->createNotebook($username, $payload, viaLegacyImport: false);
    }

    /**
     * @param  array<string, mixed>  $payload
     * @param  bool  $viaLegacyImport  the update's notes import, which runs as the system on
     *                                 behalf of a Team member and so skips the team-admin rule
     * @return array<string, mixed>
     */
    private function createNotebook(string $username, array $payload, bool $viaLegacyImport): array
    {
        $name = trim((string) ($payload['name'] ?? ''));
        if ($name === '') {
            throw new ApiHttpException(400, 'name is required.', 'bad_request');
        }

        $groupSlug = isset($payload['groupSlug']) && is_string($payload['groupSlug'])
            ? trim($payload['groupSlug'])
            : null;
        if ($groupSlug === '') {
            $groupSlug = null;
        }
        // An invited guest has no notebooks of their own (Epic #2840).
        $this->external->assertMayCreatePersonal($username, $groupSlug);

        if ($groupSlug !== null) {
            if (! in_array($groupSlug, $this->groups->allowedGroupSlugs($username), true)) {
                throw new ApiHttpException(403, 'Not a member of this team.', 'forbidden');
            }
            if (! $viaLegacyImport) {
                $this->collectionAccess->assertMayAddToTeam($username, $groupSlug);
            }
            $principalUri = AdminConstants::GROUP_PREFIX.$groupSlug;
            $group = Principal::query()->where('uri', $principalUri)->first(['uri', 'displayname']);
            if ($group === null) {
                throw new ApiHttpException(404, 'Team not found.', 'not_found');
            }
            $this->calendarCollectionsProvisioner->ensureForGroupPrincipal(
                (string) $group->uri,
                (string) ($group->displayname ?? $groupSlug),
            );
        } else {
            $principalUri = $this->collections->principalUri($username);
        }

        $uri = $this->allocateNotebookUri(
            $principalUri,
            isset($payload['id']) && is_string($payload['id']) ? $payload['id'] : null,
            $name,
        );
        $properties = [
            '{DAV:}displayname' => $name,
            '{urn:ietf:params:xml:ns:caldav}supported-calendar-component-set' => new SupportedCalendarComponentSet(['VJOURNAL']),
        ];
        if (array_key_exists('description', $payload)) {
            $properties['{'.CalDAVPlugin::NS_CALDAV.'}calendar-description'] = is_string($payload['description']) ? $payload['description'] : null;
        }
        if (array_key_exists('color', $payload) && is_string($payload['color']) && trim($payload['color']) !== '') {
            $properties[self::CALENDAR_COLOR_PROPERTY] = trim($payload['color']);
        }

        try {
            $this->backends->make()->createCollection(CollectionKind::Notebook, $principalUri, $uri, $properties);
        } catch (BadRequest $exception) {
            throw new ApiHttpException(400, $exception->getMessage(), 'invalidProperties');
        }

        $instance = $this->findNotebookInstance($principalUri, $uri);
        if ($instance === null) {
            throw new ApiHttpException(500, 'Could not load created notebook.', 'server_error');
        }

        return $this->mapNotebook($username, $instance, $groupSlug);
    }

    /**
     * @param  array<string, mixed>  $payload
     * @return array<mixed>
     */
    public function update(string $username, string $notebookId, array $payload): array
    {
        return DB::connection('wgw')->transaction(function () use ($username, $notebookId, $payload): array {
            $this->collectionAccess->restoreWhenSubscribing($username, CollectionKind::Notebook, $notebookId, $payload);
            $resolved = $this->resolveWritableNotebook($username, $notebookId);
            if ($resolved === null) {
                throw new ApiHttpException(404, 'Notebook not found.', 'not_found');
            }
            [$instance, $groupSlug] = $resolved;

            $this->collectionAccess->assertPatchAllowed(
                $instance,
                $payload,
                ['description', 'shareWith', 'groupSlug'],
                'Sharees can only change their own notebook name and color.',
            );

            $mutations = $this->collectionAccess->propertyMutations($payload);

            if ($mutations !== []) {
                $propPatch = new PropPatch($mutations);
                $this->backends->make()->updateCalendar($this->collections->backendId($instance), $propPatch);
                $propPatch->commit();
            }

            if (array_key_exists('shareWith', $payload)) {
                $this->notifyCollectionShare($username, $instance, $groupSlug, $payload['shareWith']);
            }

            if (array_key_exists('groupSlug', $payload)) {
                $this->transferOwner($username, $instance, $groupSlug, $payload['groupSlug']);
            }
            $this->collectionAccess->dismissWhenUnsubscribing($username, $instance, $payload);

            $instance->refresh();
            $groupSlug = $this->collections->groupSlugFromPrincipalUri((string) $instance->principaluri);

            return $this->mapNotebook($username, $instance, $groupSlug);
        });
    }

    /**
     * @param  array<string, mixed>  $options
     * @return array<mixed>
     */
    public function delete(string $username, string $notebookId, array $options = []): array
    {
        $resolved = $this->resolveWritableNotebook($username, $notebookId);
        if ($resolved === null) {
            throw new ApiHttpException(404, 'Notebook not found.', 'not_found');
        }
        [$instance, $groupSlug] = $resolved;
        if ($this->collectionAccess->dismissIfSharee($username, $instance)) {
            return ['ok' => true];
        }
        if ((string) $instance->uri === CalendarCollectionUris::NOTE_GENERAL) {
            throw new ApiHttpException(403, 'The General notebook cannot be deleted.', 'forbidden');
        }
        if ($this->isProvisionedGroupNotebook($instance, $groupSlug)) {
            throw new ApiHttpException(403, 'The team notebook cannot be deleted.', 'forbidden');
        }
        $this->collectionAccess->assertGroupOwnedDeleteAllowed($username, $instance);
        $this->notesRelocation->commit(
            $instance,
            $options,
            fn (string $id): ?CalendarInstance => $this->findAccessibleNotebook($username, $id),
            fn () => $this->backends->calBackend()->deleteCalendar($this->collections->backendId($instance)),
        );

        return ['ok' => true];
    }

    /**
     * Current per-notebook sync tokens for every accessible VJOURNAL collection.
     *
     * @return array<string, string> notebook api id => synctoken
     */
    public function notebookSyncTokens(string $username, bool $provision = true): array
    {
        if ($provision) {
            $this->calendarCollectionsProvisioner->ensureForPrincipal($this->collections->principalUri($username));
        }

        return $this->syncTokensFor($this->accessibleNotebookInstances($username));
    }

    /**
     * Notebook api id => synctoken of the given accessible notebook instances.
     *
     * @param  iterable<CalendarInstance>  $instances
     * @return array<string, string>
     */
    public function syncTokensFor(iterable $instances): array
    {
        $tokens = [];
        foreach ($instances as $instance) {
            $tokens[$this->apiIdForInstance($instance)] = (string) (int) ($instance->calendar->synctoken ?? 1);
        }

        return $tokens;
    }

    /** @return array<mixed> */
    public function changes(string $username, ?string $since): array
    {
        $this->calendarCollectionsProvisioner->ensureForPrincipal($this->collections->principalUri($username));

        return $this->collections->changes(
            $this->accessibleNotebookInstances($username),
            $since,
            fn (CalendarInstance $instance): string => $this->apiIdForInstance($instance),
        );
    }

    /**
     * @return array<string, mixed>
     */
    public function findOrCreateNamedForLegacyImport(string $username, string $name, ?string $groupSlug = null): array
    {
        foreach ($this->list($username)['list'] as $notebook) {
            $sameName = ($notebook['name'] ?? '') === $name;
            $sameScope = ($notebook['groupSlug'] ?? null) === $groupSlug;
            $owned = ($notebook['isSharee'] ?? false) !== true;
            if ($sameName && $sameScope && $owned) {
                return $notebook;
            }
        }

        return $this->createNotebook($username, [
            'name' => $name,
            ...(is_string($groupSlug) && $groupSlug !== '' ? ['groupSlug' => $groupSlug] : []),
        ], viaLegacyImport: true);
    }

    public function findAccessibleNotebook(string $username, string $notebookId): ?CalendarInstance
    {
        $groupSlug = CalendarCollectionUris::parseGroupNotebookApiId($notebookId);
        if ($groupSlug !== null) {
            if (! in_array($groupSlug, $this->groups->allowedGroupSlugs($username), true)) {
                return null;
            }

            return $this->ensureGroupNotebookInstance($groupSlug);
        }

        return $this->collectionAccess->findReachable(
            $username,
            fn (string $principalUri): ?CalendarInstance => $this->findNotebookInstance($principalUri, $notebookId),
        );
    }

    public function findAccessibleInstanceForCalendar(string $username, int $calendarId): ?CalendarInstance
    {
        return $this->accessibleNotebookInstances($username)
            ->first(fn (CalendarInstance $instance): bool => (int) $instance->calendarid === $calendarId);
    }

    /**
     * Every accessible notebook instance by calendar id, from one read (the
     * first instance of a calendar wins, like findAccessibleInstanceForCalendar()).
     *
     * @return array<int, CalendarInstance>
     */
    public function accessibleInstancesByCalendarId(string $username): array
    {
        $byCalendar = [];
        foreach ($this->accessibleNotebookInstances($username) as $instance) {
            $byCalendar[(int) $instance->calendarid] ??= $instance;
        }

        return $byCalendar;
    }

    /**
     * Accessible notebooks. Chat channels and docs thread pools are VJOURNAL-only
     * too, so the stored CollectionKind is the discriminator — never the uri
     * prefix, which sharee instances do not carry (regression:
     * ChatNotebookIsolationTest, DocsThreadNotebookIsolationTest).
     *
     * @return Collection<int, CalendarInstance>
     */
    private function accessibleNotebookInstances(string $username)
    {
        return $this->collectionAccess
            ->accessibleInstances($username, CollectionKind::Notebook)
            ->values();
    }

    public function apiIdForInstance(CalendarInstance $instance): string
    {
        $groupSlug = $this->collections->groupSlugFromPrincipalUri((string) $instance->principaluri);
        if ($groupSlug !== null) {
            $uri = (string) $instance->uri;
            if ($uri === CalendarCollectionUris::groupNotebookCalDavUri($groupSlug)) {
                return CalendarCollectionUris::groupNotebookApiId($groupSlug);
            }
        }

        return (string) $instance->uri;
    }

    /**
     * @return array{0: CalendarInstance, 1: ?string}|null
     */
    private function resolveWritableNotebook(string $username, string $notebookId): ?array
    {
        $instance = $this->findAccessibleNotebook($username, $notebookId);
        if ($instance === null) {
            return null;
        }

        $groupSlug = CalendarCollectionUris::parseGroupNotebookApiId($notebookId)
            ?? $this->collections->groupSlugFromPrincipalUri((string) $instance->principaluri);

        return [$instance, $groupSlug];
    }

    private function isProvisionedGroupNotebook(CalendarInstance $instance, ?string $groupSlug): bool
    {
        return $groupSlug !== null
            && (string) $instance->uri === CalendarCollectionUris::groupNotebookCalDavUri($groupSlug);
    }

    /**
     * Notes stay on calendarid; sharee rows and shareWith grants are untouched.
     */
    private function transferOwner(
        string $username,
        CalendarInstance $instance,
        ?string $currentGroupSlug,
        mixed $requested,
    ): void {
        $this->assertOwnerTransferAllowed($username, $instance, $currentGroupSlug);
        $newGroupSlug = $this->collections->normalizePatchGroupSlug($requested);
        if ($newGroupSlug === $currentGroupSlug) {
            return;
        }
        $this->collectionAccess->assertGroupOwnedTransferAllowed($username, $instance);
        $principalUri = $this->principalUriForOwnerScope($username, $instance, $newGroupSlug);
        $existing = $this->findNotebookInstance($principalUri, (string) $instance->uri);
        if ($existing !== null && (int) $existing->id !== (int) $instance->id) {
            throw new ApiHttpException(409, 'Notebook id already exists.', 'alreadyExists');
        }

        $instance->principaluri = $principalUri;
        $instance->save();
    }

    private function assertOwnerTransferAllowed(string $username, CalendarInstance $instance, ?string $currentGroupSlug): void
    {
        if ($this->shareInvites->isSharee($instance)) {
            throw new ApiHttpException(403, 'Sharees cannot change notebook owner.', 'forbidden');
        }
        if (! $this->shareInvites->canShareAs($username, $instance, $currentGroupSlug)) {
            throw new ApiHttpException(403, 'Only notebook administrators can change owner.', 'forbidden');
        }
        $uri = (string) $instance->uri;
        if ($uri === CalendarCollectionUris::NOTE_GENERAL || $uri === CalendarCollectionUris::NOTE_GENERAL) {
            throw new ApiHttpException(403, 'The General notebook cannot change owner.', 'forbidden');
        }
        if ($this->isProvisionedGroupNotebook($instance, $currentGroupSlug)) {
            throw new ApiHttpException(403, 'The team notebook cannot change owner.', 'forbidden');
        }
    }

    private function principalUriForOwnerScope(
        string $username,
        CalendarInstance $instance,
        ?string $groupSlug,
    ): string {
        $principalUri = $this->collections->ownerScopePrincipalUri($username, $groupSlug);
        if ($groupSlug !== null && (string) $instance->uri === CalendarCollectionUris::groupNotebookCalDavUri($groupSlug)) {
            throw new ApiHttpException(409, 'Notebook id already exists.', 'alreadyExists');
        }

        return $principalUri;
    }

    private function allocateNotebookUri(string $principalUri, ?string $requestedId, string $name): string
    {
        if ($requestedId !== null && $requestedId !== '') {
            if (in_array($requestedId, CalendarCollectionUris::reservedNoteViewSlugs(), true)) {
                throw new ApiHttpException(
                    409,
                    'This notebook id is reserved for a Notes view.',
                    'alreadyExists',
                );
            }
            $this->collections->rejectReservedPrefix($requestedId, fn (CollectionKind $owner): string => match ($owner) {
                CollectionKind::ChatChannel => 'This notebook id is reserved for chat channels.',
                CollectionKind::DocsThreadPool => 'This notebook id is reserved for docs threads.',
                default => 'This notebook id is reserved for threads.',
            });
            if (
                in_array($requestedId, CalendarCollectionUris::reservedNoteUriSlugs(), true)
                || $this->collections->uriTaken($principalUri, $requestedId)
            ) {
                throw new ApiHttpException(409, 'Notebook id already exists.', 'alreadyExists');
            }

            return $requestedId;
        }
        $base = Str::slug($name, '-') ?: 'notes';
        if (str_starts_with($base, 'group-')) {
            $base = 'notebook-'.substr($base, strlen('group-'));
        }
        $base = $this->collections->prefixReservedSlug($base, 'notebook-');
        if (in_array($base, CalendarCollectionUris::reservedNoteUriSlugs(), true)) {
            $base = 'notebook';
        }

        return $this->collections->freeUri($principalUri, $base);
    }

    private function notifyCollectionShare(
        string $username,
        CalendarInstance $instance,
        ?string $groupSlug,
        mixed $shareWith,
    ): void {
        $added = CollectionSharedNotify::applyAndAddedUsernames(
            $this->shareInvites,
            $instance,
            $groupSlug,
            $shareWith,
            $username,
        );
        if ($added === []) {
            return;
        }
        $grants = $this->shareInvites->shareWithForOwner($instance, $groupSlug) ?? [];
        $mapped = $this->mapNotebook($username, $instance, $groupSlug);
        $name = (string) ($mapped['name'] ?? $mapped['id'] ?? 'notebook');
        $id = (string) ($mapped['id'] ?? $instance->uri);
        foreach ($added as $sharee) {
            $grant = $grants[$sharee] ?? null;
            $access = is_array($grant) && $grant['mayWrite'] === true ? 'write' : 'read';
            $this->eventDispatch->fireMutation(
                $username,
                'notes',
                CollectionSharedNotify::NOTES_ACTION,
                'notes/'.$id,
                [
                    ...CollectionSharedNotify::eventData(
                        'notes',
                        CollectionSharedNotify::actorLabel($username),
                        $name,
                        $id,
                        $access,
                        [$sharee],
                    ),
                    ...app(NotificationProjects::class)->scopeForCollection((int) $instance->calendarid),
                ],
            );
        }
    }

    /** @return array<mixed> */
    private function mapNotebook(string $username, CalendarInstance $instance, ?string $groupSlug = null): array
    {
        $uri = (string) $instance->uri;
        $name = trim((string) ($instance->displayname ?? '')) ?: $uri;
        $isGroup = $groupSlug !== null;
        $isSharedGroupList = $this->isProvisionedGroupNotebook($instance, $groupSlug);
        $isSharee = $this->shareInvites->isSharee($instance);
        $isOwnedGeneral = ! $isSharee && ! $isGroup && $uri === CalendarCollectionUris::NOTE_GENERAL;
        $mayShare = $this->shareInvites->canShareAs($username, $instance, $groupSlug);
        $mayWrite = ! $this->shareInvites->isReadOnly($instance);
        $groupMayDelete = $this->collectionAccess->mayDeleteGroupOwned($username, $instance);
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
                'mayDelete' => $groupMayDelete && ! $isSharedGroupList && $uri !== CalendarCollectionUris::NOTE_GENERAL,
                'mayShare' => $mayShare,
            ],
        };

        return [
            'id' => $isSharedGroupList && is_string($groupSlug) ? CalendarCollectionUris::groupNotebookApiId($groupSlug) : $uri,
            'role' => match (true) {
                $isOwnedGeneral => 'general',
                $isSharedGroupList => 'group',
                $isSharee => null,
                default => null,
            },
            'name' => $name,
            'description' => is_string($instance->description) && trim($instance->description) !== '' ? trim($instance->description) : null,
            'color' => is_string($instance->calendarcolor) && trim($instance->calendarcolor) !== '' ? trim($instance->calendarcolor) : null,
            'sortOrder' => (int) ($instance->calendarorder ?? $instance->id ?? 0),
            'isDefault' => $isOwnedGeneral,
            'isSubscribed' => true,
            'scope' => $isGroup ? 'group' : 'personal',
            'groupSlug' => $isGroup ? $groupSlug : null,
            'shareWith' => $this->shareInvites->shareWithFor($username, $instance, $groupSlug),
            'isSharee' => $isSharee,
            ...$this->collectionAccess->projectFields($instance, $rights),
        ];
    }

    /** @param  Builder<Calendar>  $query */
    private static function notebooks(Builder $query): void
    {
        $query->ofKind(CollectionKind::Notebook);
    }

    private function findNotebookInstance(string $principalUri, string $notebookUri): ?CalendarInstance
    {
        return $this->collections->findInstance($principalUri, $notebookUri, self::notebooks(...));
    }

    private function ensureGroupNotebookInstance(string $groupSlug): ?CalendarInstance
    {
        return $this->collections->findGroupInstance(
            $groupSlug,
            CalendarCollectionUris::groupNotebookCalDavUri($groupSlug),
            self::notebooks(...),
        );
    }
}
