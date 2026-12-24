<?php

declare(strict_types=1);

namespace App\Services\Chat;

use App\Exceptions\ApiHttpException;
use App\Models\CalendarInstance;
use App\Services\Admin\AdminConstants;
use App\Services\Calendars\CalDavCollections;
use App\Services\Calendars\CalendarCollectionAccess;
use App\Services\Drive\DriveGroupResolver;
use App\Services\Drive\DriveShareAuthorizer;
use App\Services\Drive\DriveShareOwnerReach;
use App\Services\Teams\TeamColleagues;
use App\Services\Threads\ThreadAuthorNames;

/**
 * POST /chat/channels/{channelId}/file-access (#1625): who can already open
 * these Drive files, so the composer knows what to ask before sending.
 * Read-only. A file the caller cannot view, a deleted file, a folder and an
 * unknown id are all `notFound`, indistinguishable.
 */
final class ChatFileAccessChecker
{
    public function __construct(
        private readonly ChatChannelRepository $channels,
        private readonly CalendarCollectionAccess $collectionAccess,
        private readonly ChatAttachmentFolders $folders,
        private readonly CalDavCollections $collections,
        private readonly ChatFileNodes $nodes,
        private readonly ChatFileOpenCheck $openCheck,
        private readonly DriveShareAuthorizer $authorizer,
        private readonly DriveShareOwnerReach $ownerReach,
        private readonly DriveGroupResolver $groups,
        private readonly TeamColleagues $colleagues,
    ) {}

    /**
     * The channel's own Team when it is Team-owned (not merely shared with one).
     */
    public function teamSlugOf(CalendarInstance $instance): ?string
    {
        return $this->collections->groupSlugFromPrincipalUri($this->folders->ownerPrincipalUri($instance));
    }

    /**
     * Current roster without the caller, hidden grants dropped.
     *
     * @return list<string>
     */
    public function rosterWithoutCaller(CalendarInstance $instance, string $username): array
    {
        $roster = [];
        foreach ($this->channels->rosterUsernames($instance, null, true) as $member) {
            if (strcasecmp($member, $username) !== 0) {
                $roster[strtolower($member)] = strtolower($member);
            }
        }

        return array_values($roster);
    }

    /**
     * @param  list<string>  $nodeIds
     * @return array{nodes: list<array<string, mixed>>, notFound: list<string>}
     */
    public function check(string $username, string $channelId, array $nodeIds): array
    {
        $instance = $this->channels->findAccessibleChannel($username, $channelId);
        if ($instance === null) {
            throw new ApiHttpException(404, 'Channel not found.', 'not_found');
        }
        $this->collectionAccess->assertCollectionWritable($instance, 'This channel is read-only.');

        $nodeIds = array_values(array_unique($nodeIds));
        $live = $this->nodes->liveFiles($nodeIds);
        $principal = ['username' => $username, 'role' => 'user'];
        $viewable = [];
        $notFound = [];
        foreach ($nodeIds as $nodeId) {
            $node = $live[$nodeId] ?? null;
            if ($node !== null && $this->authorizer->mayView($this->nodes->pathOf($node), $principal)) {
                $viewable[$nodeId] = $node;
            } else {
                $notFound[] = $nodeId;
            }
        }

        $roster = $this->rosterWithoutCaller($instance, $username);
        $paths = array_values(array_unique(array_map($this->nodes->pathOf(...), array_values($viewable))));
        $open = $roster === [] || $paths === [] ? [] : $this->openCheck->canOpenMany($roster, $paths);
        $teamSlug = $this->teamSlugOf($instance);
        $teamName = $teamSlug === null ? null : $this->teamName($username, $teamSlug);

        $list = [];
        foreach ($viewable as $nodeId => $node) {
            $path = $this->nodes->pathOf($node);
            $canGrant = $this->ownerReach->principalReachesPath($username, $path);
            $cannotOpen = array_values(array_filter($roster, static fn (string $member): bool => ! ($open[$member][$path] ?? false)));
            $entry = [
                'nodeId' => $nodeId,
                'name' => (string) $node->name,
                'type' => ChatFileNodes::mediaType($node),
                'size' => max(0, (int) ($node->size_bytes ?? 0)),
                'canGrant' => $canGrant,
                'everyoneCanOpen' => $cannotOpen === [],
            ];
            if ($teamSlug !== null) {
                $entry['team'] = [
                    'groupSlug' => $teamSlug,
                    'name' => $teamName,
                    'missing' => ! $this->teamHasPath($teamSlug, $path),
                ];
            } elseif ($canGrant) {
                $entry['missing'] = $this->grantablePeople($username, $cannotOpen);
            }
            $list[] = $entry;
        }

        return ['nodes' => $list, 'notFound' => $notFound];
    }

    /** True when the path lies under the Team's drive, or an active Team grant covers it. */
    public function teamHasPath(string $slug, string $path): bool
    {
        return str_starts_with($path, '/groups/'.$slug.'/') || $this->openCheck->teamGrantCovers($slug, $path);
    }

    /**
     * @param  list<string>  $members
     * @return list<array{username: string, displayName: string}>
     */
    private function grantablePeople(string $caller, array $members): array
    {
        $grantable = array_values(array_filter(
            $members,
            fn (string $member): bool => $this->colleagues->sharesTeamIgnoringAdminRole($caller, $member),
        ));
        $names = ThreadAuthorNames::lookup($grantable);

        return array_map(
            static fn (string $member): array => ['username' => $member, 'displayName' => $names[$member] ?? $member],
            $grantable,
        );
    }

    private function teamName(string $username, string $slug): string
    {
        return $this->groups->groupDisplayNames($username)[AdminConstants::GROUP_PREFIX.$slug] ?? $slug;
    }
}
