<?php

declare(strict_types=1);

namespace App\Services\Drive;

use App\Exceptions\ApiHttpException;
use App\Models\DriveShare;
use App\Models\DriveShareGrant;
use App\Models\DriveShareSession;
use App\Services\Chat\ChatAttachmentFolders;
use App\Services\Chat\ChatChannelRepository;
use App\Services\Guest\GuestUsername;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Services\Projects\ProjectCollaboratorGrants;
use App\Services\Projects\ProjectFolderRegistry;
use App\Storage\StoragePaths;
use Illuminate\Support\Carbon;

class DriveShareAuthorizer
{
    public function __construct(
        private StoragePaths $paths,
        private DriveGroupResolver $groups,
        private DriveShareGrantResolver $grantResolver,
        private DriveSharePathScope $scope,
        private CollabDocFormats $collabDocFormats,
        private FileNodeIndexService $fileNodes,
        private DriveShareOwnerReach $ownerReach,
        private ProjectFolderRegistry $projectFolders,
        private ChatAttachmentFolders $chatFolders,
        private ChatChannelRepository $chatChannels,
        private ProjectCollaboratorGrants $collaborators,
    ) {}

    /**
     * @param  array{username: string, role: string}  $principal
     */
    public function assertMayRead(string $virtualPath, array $principal): void
    {
        $rights = $this->effectiveRights($virtualPath, $principal);
        if (! $rights['mayView']) {
            $this->deny();
        }
    }

    /**
     * Whether the caller may view the path; a path they cannot reach reads as false.
     *
     * @param  array{username: string, role: string}  $principal
     */
    public function mayView(string $virtualPath, array $principal): bool
    {
        return $this->rightsOrNone($virtualPath, $principal)['mayView'];
    }

    /**
     * {@see mayView()} for many paths of one caller, reading the caller's Teams and member
     * grants once instead of once per path.
     *
     * @param  list<string>  $virtualPaths
     * @param  array{username: string, role: string}  $principal
     * @return array<string, bool> by path as given
     */
    public function mayViewMany(array $virtualPaths, array $principal): array
    {
        $known = null;
        if ($virtualPaths !== [] && strtolower(trim((string) $principal['role'])) !== 'guest') {
            $username = strtolower(trim((string) $principal['username']));
            $slugs = $this->groups->allowedGroupSlugs($username);
            $grants = null;
            // Read only when a path is not the caller's own: own and Team files need no grant.
            $known = ['slugs' => $slugs, 'grants' => function () use (&$grants, $username, $slugs): array {
                return $grants ??= $this->grantResolver->activeMemberGrants($username, $slugs);
            }];
        }
        $out = [];
        foreach ($virtualPaths as $path) {
            try {
                $out[$path] ??= $this->pathContext($path, $principal, $known)['rights']['mayView'];
            } catch (\InvalidArgumentException) {
                $out[$path] = false;
            }
        }

        return $out;
    }

    /**
     * @param  array{username: string, role: string}  $principal
     */
    public function assertMayEditContent(string $virtualPath, array $principal): void
    {
        $rights = $this->effectiveRights($virtualPath, $principal);
        if (! $rights['mayEditContent']) {
            $this->deny();
        }
    }

    /**
     * @param  array{username: string, role: string}  $principal
     */
    public function assertMayComment(string $virtualPath, array $principal): void
    {
        $rights = $this->effectiveRights($virtualPath, $principal);
        if (! $rights['mayComment']) {
            $this->deny();
        }
    }

    /**
     * @param  array{username: string, role: string}  $principal
     */
    public function assertMayManageStructure(string $virtualPath, array $principal): void
    {
        $rights = $this->effectiveRights($virtualPath, $principal);
        if (! $rights['mayManageStructure']) {
            $this->deny();
        }
    }

    /**
     * @param  array{username: string, role: string}  $principal
     */
    public function assertMoveWithinScope(string $fromPath, string $toPath, array $principal): void
    {
        $this->assertNotDriveRoot($fromPath);
        $this->assertNotProjectFolder($fromPath);
        $from = $this->resolvePathContext($fromPath, $principal);
        $to = $this->resolvePathContext($toPath, $principal);

        if (! $from['rights']['mayManageStructure'] || ! $to['rights']['mayManageStructure']) {
            $this->deny();
        }
        if (($from['scopeRoot'] ?? null) !== ($to['scopeRoot'] ?? null)) {
            $this->deny();
        }
    }

    /**
     * @param  array{username: string, role: string}  $principal
     * @return array{
     *   mayView: bool,
     *   mayComment: bool,
     *   mayReview: bool,
     *   mayEditContent: bool,
     *   mayManageStructure: bool,
     *   mayShare: bool
     * }
     */
    public function effectiveRights(string $virtualPath, array $principal): array
    {
        return $this->resolvePathContext($virtualPath, $principal)['rights'];
    }

    /**
     * scopeRoot for the principal at this path (null = own/group tree). Throws (deny) when no access.
     *
     * @param  array{username: string, role: string}  $principal
     */
    public function scopeRootFor(string $virtualPath, array $principal): ?string
    {
        return $this->resolvePathContext($virtualPath, $principal)['scopeRoot'];
    }

    /**
     * True when the path is exactly the root of the grant/share the principal reaches it through.
     *
     * @param  array{username: string, role: string}  $principal
     */
    public function isGrantScopeRoot(string $virtualPath, array $principal): bool
    {
        try {
            $scopeRoot = $this->scopeRootFor($virtualPath, $principal);
        } catch (\InvalidArgumentException) {
            return false;
        }

        return $scopeRoot !== null && $scopeRoot === $this->scope->normalize($virtualPath);
    }

    /**
     * Refuses deleting a grant scope root or a Project folder on its own.
     *
     * @param  array{username: string, role: string}  $principal
     */
    public function assertNotGrantScopeRoot(string $virtualPath, array $principal): void
    {
        if ($this->isGrantScopeRoot($virtualPath, $principal)) {
            $this->deny();
        }
        $this->assertNotDriveRoot($virtualPath);
        $this->assertNotProjectFolder($virtualPath);
    }

    /** A Drive root (`/users/{name}`, `/groups/{team}`) goes with its user or Team and is never renamed, moved or deleted (#819). */
    private function assertNotDriveRoot(string $virtualPath): void
    {
        if (preg_match('#^/(users|groups)/[^/]+$#', $this->scope->normalize($virtualPath)) === 1) {
            throw new ApiHttpException(403, 'A Drive root goes with its user or Team.', 'drive_root');
        }
    }

    /** A Project folder follows its Project (#817): it is renamed, moved or deleted only through the Project. */
    private function assertNotProjectFolder(string $virtualPath): void
    {
        if ($this->projectFolders->isProjectFolderKey($this->paths->virtualToStorageKey($virtualPath))) {
            throw new ApiHttpException(403, 'A Project folder follows its Project. Rename or delete the Project instead.', 'project_folder');
        }
    }

    /**
     * Share owner when a non-guest principal reaches the path only through a member grant; else null.
     *
     * @param  array{username: string, role: string}  $principal
     */
    public function memberGrantOwner(string $virtualPath, array $principal): ?string
    {
        $path = $this->scope->normalize($virtualPath);
        $username = strtolower(trim((string) $principal['username']));
        if (strtolower(trim((string) $principal['role'])) === 'guest') {
            return null;
        }
        $groupSlugs = $this->groups->allowedGroupSlugs($username);
        if ($this->paths->isPathAllowed($path, $username, $groupSlugs, false)) {
            return null;
        }
        $grant = $this->grantResolver->resolveMemberGrant($username, $path, $groupSlugs);

        return $grant !== null ? $grant['ownerUsername'] : null;
    }

    /**
     * @param  array{username: string, role: string}  $principal
     */
    public function listingRightsContext(array $principal, string $listingDir): DriveShareListingRightsContext
    {
        $context = $this->resolvePathContext($listingDir, $principal);
        $dir = $this->scope->normalize($listingDir);
        $entryRights = in_array($dir, ['/users', '/groups'], true)
            ? fn (string $path): array => $this->rightsOrNone($path, $principal)
            : null;
        // Drive roots themselves are not shareable, but owners may still share children listed under them.
        $mayShareInListing = $context['rights']['mayShare']
            || ($context['access'] === DriveShareAccess::FULL && $this->scope->isTopLevelDrive($dir));

        return new DriveShareListingRightsContext(
            [
                'scopeRoot' => $context['scopeRoot'],
                'access' => $context['access'],
                'mayShare' => $mayShareInListing,
            ],
            $this->scope,
            $this->collabDocFormats,
            $this->paths,
            $entryRights,
        );
    }

    /**
     * @param  array{username: string, role: string}  $principal
     * @return array{mayView: bool, mayComment: bool, mayReview: bool, mayEditContent: bool, mayManageStructure: bool, mayShare: bool}
     */
    private function rightsOrNone(string $virtualPath, array $principal): array
    {
        try {
            return $this->effectiveRights($virtualPath, $principal);
        } catch (\InvalidArgumentException) {
            return DriveShareAccess::none();
        }
    }

    /**
     * @param  array{username: string, role: string}  $principal
     * @return array{
     *   scopeRoot: string|null,
     *   access: string,
     *   rights: array{
     *     mayView: bool,
     *     mayComment: bool,
     *     mayReview: bool,
     *     mayEditContent: bool,
     *     mayManageStructure: bool,
     *     mayShare: bool
     *   }
     * }
     */
    public function resolvePathContext(string $virtualPath, array $principal): array
    {
        return $this->pathContext($virtualPath, $principal, null);
    }

    /**
     * {@see resolvePathContext()}, with the caller's Teams and member grants when already read.
     *
     * @param  array{username: string, role: string}  $principal
     * @param  array{slugs: list<string>, grants: \Closure(): list<array{0: DriveShareGrant, 1: 'user'|'group'}>}|null  $known
     * @return array{
     *   scopeRoot: string|null,
     *   access: string,
     *   rights: array{
     *     mayView: bool,
     *     mayComment: bool,
     *     mayReview: bool,
     *     mayEditContent: bool,
     *     mayManageStructure: bool,
     *     mayShare: bool
     *   }
     * }
     */
    private function pathContext(string $virtualPath, array $principal, ?array $known): array
    {
        $path = $this->scope->normalize($virtualPath);
        $username = strtolower(trim((string) $principal['username']));
        $role = strtolower(trim((string) $principal['role']));

        if ($role !== 'guest') {
            $groupSlugs = $known['slugs'] ?? $this->groups->allowedGroupSlugs($username);
            if (in_array($path, ['/', '/users', '/groups'], true) && ! GuestUsername::isGuest($username)) {
                // The drive roots are a directory to browse: nobody writes or shares there.
                // An invited guest (Epic #2840) browses no directory of members.
                return [
                    'scopeRoot' => null,
                    'access' => DriveShareAccess::VIEW,
                    'rights' => DriveShareAccess::rightsFor(DriveShareAccess::VIEW, false),
                ];
            }
            if ($this->paths->isPathAllowed($path, $username, $groupSlugs, false)) {
                $mayShare = ! $this->scope->isTopLevelDrive($path);
                $isNotePath = $this->paths->isNotePath($path);

                return [
                    'scopeRoot' => null,
                    'access' => DriveShareAccess::FULL,
                    'rights' => DriveShareAccess::rightsFor(DriveShareAccess::FULL, true, $mayShare, $isNotePath),
                ];
            }

            $inherited = $this->inheritAttachmentContext($path, $principal)
                ?? $this->inheritChatAttachmentContext($path, $username);
            if ($inherited !== null) {
                return $inherited;
            }

            // A collaborator's Project folder grant (#2841) is full, so it goes before any share the
            // same person holds inside it: an earlier view share must not cap them.
            $grant = $this->collaboratorFolderGrant($username, $path)
                ?? ($known !== null
                    ? $this->grantResolver->winningMemberGrant($known['grants'](), $path)
                    : $this->grantResolver->resolveMemberGrant($username, $path, $groupSlugs));
            if ($grant !== null) {
                $isCollabDoc = $this->collabDocFormats->isCollabDocPath($path);
                $isNotePath = $this->paths->isNotePath($path);

                return [
                    'scopeRoot' => $grant['rootPath'],
                    'access' => $grant['access'],
                    'rights' => DriveShareAccess::rightsFor($grant['access'], $isCollabDoc, false, $isNotePath),
                ];
            }
        }

        if ($role === 'guest' && str_starts_with($username, 'share:')) {
            $inherited = $this->inheritAttachmentContext($path, $principal);
            if ($inherited !== null) {
                return $inherited;
            }

            $sessionKey = substr($username, strlen('share:'));
            if ($sessionKey === '') {
                $this->deny();
            }

            $session = $this->activeSession($sessionKey);
            $share = $session->share;
            if ($share === null) {
                $this->deny();
            }

            $rootPath = $this->scope->normalize((string) $share->path);
            if ($this->scope->isInert($rootPath)) {
                $this->deny();
            }
            if (! $this->scope->isWithin($rootPath, $path)) {
                $this->deny();
            }

            $access = (string) $share->default_access;
            $isCollabDoc = $this->collabDocFormats->isCollabDocPath($path);
            $isNotePath = $this->paths->isNotePath($path);

            return [
                'scopeRoot' => $rootPath,
                'access' => $access,
                'rights' => DriveShareAccess::rightsFor($access, $isCollabDoc, false, $isNotePath),
            ];
        }

        $this->deny();
    }

    /**
     * A Project folder the user collaborates on (#2841), as a member grant would: the folder is the
     * scope root, everything in it is the Team's own content (full, never shareable). The folder
     * itself stays guarded against delete, rename and move by the Project folder guards.
     *
     * @return array{rootPath: string, access: string}|null
     */
    private function collaboratorFolderGrant(string $username, string $path): ?array
    {
        $folderKey = $this->collaborators->folderKeyContaining($username, ltrim($path, '/'));

        return $folderKey === null ? null : ['rootPath' => '/'.$folderKey, 'access' => DriveShareAccess::FULL];
    }

    /**
     * The live share session behind a guest subject (`share:{sessionKey}`),
     * or null when it was revoked or expired, or its share was revoked,
     * expired, or lost its owner (#1622 download tickets).
     */
    public function liveGuestSession(string $username): ?DriveShareSession
    {
        if (! str_starts_with($username, 'share:') || $username === 'share:') {
            return null;
        }
        try {
            return $this->activeSession(substr($username, strlen('share:')));
        } catch (DriveAccessDeniedException) {
            return null;
        }
    }

    private function activeSession(string $sessionKey): DriveShareSession
    {
        /** @var DriveShareSession|null $session */
        $session = DriveShareSession::query()
            ->with('share')
            ->where('session_key', $sessionKey)
            ->whereNull('revoked_at')
            ->first();

        if ($session === null || $session->share === null) {
            $this->deny();
        }

        $now = Carbon::now();
        if ($session->expires_at->lessThanOrEqualTo($now)) {
            $this->deny();
        }

        /** @var DriveShare $share */
        $share = $session->share;
        if ($share->revoked_at !== null || ! $this->ownerReach->ownerReachesShare($share)) {
            $this->deny();
        }
        if ($share->expires_at !== null && $share->expires_at->lessThanOrEqualTo($now)) {
            $this->deny();
        }

        return $session;
    }

    /**
     * Paths under `/{users|groups}/{principal}/.attachments/{docNodeId}/` inherit
     * the Doc FileNode's current rights. Editors may also manage files in that
     * prefix (upload/GC) without gaining mayShare on the hidden tree.
     *
     * @param  array{username: string, role: string}  $principal
     * @return array{
     *   scopeRoot: string|null,
     *   access: string,
     *   rights: array{
     *     mayView: bool,
     *     mayComment: bool,
     *     mayReview: bool,
     *     mayEditContent: bool,
     *     mayManageStructure: bool,
     *     mayShare: bool
     *   }
     * }|null
     */
    private function inheritAttachmentContext(string $path, array $principal): ?array
    {
        $parsed = DocAttachmentPaths::parseStorageKey($this->paths->virtualToStorageKey($path));
        if ($parsed === null) {
            return null;
        }
        $doc = $this->fileNodes->liveByNodeId($parsed['docNodeId']);
        if ($doc === null) {
            return null;
        }
        $pathPrefix = DocAttachmentPaths::principalPrefix($this->paths->virtualToStorageKey($path));
        $docPrefix = DocAttachmentPaths::principalPrefix((string) $doc->storage_key);
        if ($pathPrefix === null || $pathPrefix !== $docPrefix) {
            return null;
        }
        if (DocAttachmentPaths::parseStorageKey((string) $doc->storage_key) !== null) {
            return null;
        }

        $context = $this->resolvePathContext('/'.ltrim((string) $doc->storage_key, '/'), $principal);
        $rights = $context['rights'];
        if ($rights['mayEditContent']) {
            $rights['mayManageStructure'] = true;
        }
        $rights['mayShare'] = false;

        return [
            'scopeRoot' => $context['scopeRoot'],
            'access' => $context['access'],
            'rights' => $rights,
        ];
    }

    /**
     * Chat images (#2495): `/{users|groups}/{owner}/.attachments/{chat-…|dm-…}/…`
     * is view-only for every reader of that channel, checked live, when the
     * prefix is the channel collection owner's. Members only (no guests).
     *
     * @return array{
     *   scopeRoot: string|null,
     *   access: string,
     *   rights: array{
     *     mayView: bool,
     *     mayComment: bool,
     *     mayReview: bool,
     *     mayEditContent: bool,
     *     mayManageStructure: bool,
     *     mayShare: bool
     *   }
     * }|null
     */
    private function inheritChatAttachmentContext(string $path, string $username): ?array
    {
        $parsed = ChatAttachmentPaths::parseStorageKey($this->paths->virtualToStorageKey($path));
        if ($parsed === null || $username === '') {
            return null;
        }
        $channel = $this->chatChannels->findAccessibleChannel($username, $parsed['channelId']);
        if ($channel === null
            || ChatAttachmentPaths::prefixForPrincipalUri($this->chatFolders->ownerPrincipalUri($channel)) !== $parsed['prefix']) {
            return null;
        }

        return [
            'scopeRoot' => '/'.ChatAttachmentPaths::folderKey($parsed['prefix'], $parsed['channelId']),
            'access' => DriveShareAccess::VIEW,
            'rights' => DriveShareAccess::rightsFor(DriveShareAccess::VIEW, false),
        ];
    }

    private function deny(): never
    {
        throw new DriveAccessDeniedException;
    }
}
