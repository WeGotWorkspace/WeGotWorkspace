<?php

declare(strict_types=1);

namespace App\Services\Chat;

use App\Exceptions\ApiHttpException;
use App\Models\CalendarInstance;
use App\Models\DriveShare;
use App\Services\Drive\DriveShareAccess;
use App\Services\Drive\DriveShareAuthorizer;
use App\Services\Drive\DriveShareChatGrants;
use App\Services\Drive\DriveShareNotifier;
use App\Services\Drive\DriveShareOwnerReach;
use App\Services\Teams\TeamColleagues;

/**
 * Create side of Drive file references (#1625): validate the nodes and grants
 * of a new message, apply the grants inside the caller's transaction, and send
 * the Drive notices after it commits.
 *
 * Nothing is written until {@see applyGrants()}; every refusal happens before.
 */
final class ChatFileAttachments
{
    public const MAX_ITEMS = 10;

    public function __construct(
        private readonly ChatFileNodes $nodes,
        private readonly ChatFileAccessChecker $access,
        private readonly DriveShareAuthorizer $authorizer,
        private readonly DriveShareOwnerReach $ownerReach,
        private readonly DriveShareChatGrants $grants,
        private readonly DriveShareNotifier $notifier,
        private readonly TeamColleagues $colleagues,
    ) {}

    /**
     * @param  list<array{nodeId: string, grants?: list<array<string, mixed>>}>  $files
     * @return array{
     *     refs: list<array{nodeId: string, name: string, type: string, size: int}>,
     *     grants: list<array{path: string, grants: array<string, string>}>
     * }
     */
    public function prepare(CalendarInstance $instance, string $username, array $files, int $imageCount): array
    {
        $byNode = [];
        foreach ($files as $file) {
            $byNode[$file['nodeId']] ??= $file;
        }
        if ($byNode === []) {
            return ['refs' => [], 'grants' => []];
        }
        if (count($byNode) + $imageCount > self::MAX_ITEMS) {
            throw $this->invalid();
        }

        // Step 1: every node is a live file the caller may view.
        $live = $this->nodes->liveFiles(array_keys($byNode));
        $principal = ['username' => $username, 'role' => 'user'];
        $refs = [];
        $paths = [];
        foreach ($byNode as $nodeId => $_file) {
            $node = $live[(string) $nodeId] ?? null;
            if ($node === null || ! $this->authorizer->mayView($this->nodes->pathOf($node), $principal)) {
                throw $this->invalid();
            }
            $paths[(string) $nodeId] = $this->nodes->pathOf($node);
            $refs[] = [
                'nodeId' => (string) $nodeId,
                'name' => ChatAttachmentFolders::sanitizeName((string) $node->name, 'bin'),
                'type' => ChatFileNodes::mediaType($node),
                'size' => max(0, (int) ($node->size_bytes ?? 0)),
            ];
        }

        // Step 2: every grant, before anything is written.
        $roster = array_flip($this->access->rosterWithoutCaller($instance, $username));
        $teamSlug = $this->access->teamSlugOf($instance);
        $plans = [];
        foreach ($byNode as $nodeId => $file) {
            $listed = $file['grants'] ?? [];
            $map = [];
            foreach ($listed as $grant) {
                $this->addGrant($map, $grant, $roster, $teamSlug, $username);
            }
            if ($listed !== []) {
                $plans[] = ['path' => $paths[(string) $nodeId], 'grants' => $map];
            }
        }
        foreach ($plans as $plan) {
            if (! $this->ownerReach->principalReachesPath($username, $plan['path'])) {
                throw new ApiHttpException(403, 'Cannot share this path.', 'forbidden');
            }
        }

        return ['refs' => $refs, 'grants' => array_values(array_filter($plans, static fn (array $plan): bool => $plan['grants'] !== []))];
    }

    /**
     * Inside the caller's transaction. Returns what to notify once it commits.
     *
     * @param  array{grants: list<array{path: string, grants: array<string, string>}>}  $prepared
     * @return list<array{share: DriveShare, notify: list<string>}>
     */
    public function applyGrants(string $username, array $prepared): array
    {
        $notices = [];
        foreach ($prepared['grants'] as $plan) {
            $notices[] = $this->grants->apply($username, $plan['path'], $plan['grants']);
        }

        return $notices;
    }

    /**
     * After commit only. A Team grant sends no Drive notice (the chat message
     * already reaches the Team); a reused share notifies only the people this
     * request added.
     *
     * @param  list<array{share: DriveShare, notify: list<string>}>  $notices
     */
    public function sendNotices(string $username, array $notices): void
    {
        foreach ($notices as $notice) {
            if ($notice['notify'] !== []) {
                $this->notifier->notifySharees($username, $notice['share'], $notice['notify']);
            }
        }
    }

    /**
     * @param  array<string, string>  $map
     * @param  array<string, int>  $roster
     * @param  array<string, mixed>  $grant
     */
    private function addGrant(array &$map, array $grant, array $roster, ?string $teamSlug, string $username): void
    {
        $access = DriveShareAccess::normalize((string) ($grant['access'] ?? ''));
        $user = is_string($grant['username'] ?? null) ? strtolower(trim($grant['username'])) : '';
        $slug = is_string($grant['groupSlug'] ?? null) ? trim($grant['groupSlug']) : '';
        if (! in_array($access, [DriveShareAccess::VIEW, DriveShareAccess::EDIT], true) || ($user === '') === ($slug === '')) {
            throw $this->invalid();
        }
        if ($slug !== '') {
            if ($teamSlug === null || $slug !== $teamSlug) {
                throw $this->invalid();
            }
            $key = 'groups/'.$slug;
        } else {
            if ($teamSlug !== null || ! isset($roster[$user])) {
                throw $this->invalid();
            }
            // Drive refuses someone who shares no Team with the sender: skipped, they see "unavailable".
            if (! $this->colleagues->sharesTeamIgnoringAdminRole($username, $user)) {
                return;
            }
            $key = $user;
        }
        if (! isset($map[$key]) || DriveShareAccess::rank($access) > DriveShareAccess::rank($map[$key])) {
            $map[$key] = $access;
        }
    }

    private function invalid(): ApiHttpException
    {
        return new ApiHttpException(400, 'files must reference Drive files you can read, with valid grants.', 'invalidProperties', ['files']);
    }
}
