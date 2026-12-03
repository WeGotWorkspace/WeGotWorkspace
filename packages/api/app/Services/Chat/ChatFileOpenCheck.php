<?php

declare(strict_types=1);

namespace App\Services\Chat;

use App\Models\DriveShareGrant;
use App\Services\Drive\DriveGroupResolver;
use App\Services\Drive\DriveShareGrantResolver;
use App\Services\Drive\DriveShareOwnerReach;
use App\Services\Drive\DriveSharePathScope;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;

/**
 * The one "can open" check behind chat file attachments (#1625). A member can
 * open a path when Drive would give them `mayView`: it lies in their own drive
 * or a Team drive they belong to (no grant row needed), or an active grant
 * covers it that {@see DriveShareGrantResolver::candidateFromGrant} accepts
 * (visible, not revoked or expired, share owner still reaches the path, file
 * inside the share path, a grant on an ancestor folder counts).
 *
 * Built for batches: each member's grants are loaded once, however many paths
 * are asked about. A path in the product trash or an archived Project folder
 * is never open.
 */
final class ChatFileOpenCheck
{
    public function __construct(
        private readonly DriveShareOwnerReach $ownerReach,
        private readonly DriveShareGrantResolver $grants,
        private readonly DriveGroupResolver $groups,
        private readonly DriveSharePathScope $scope,
    ) {}

    /**
     * @param  list<string>  $usernames
     * @param  list<string>  $paths  normalized virtual paths
     * @return array<string, array<string, bool>> lower-case username => path => can open
     */
    public function canOpenMany(array $usernames, array $paths): array
    {
        $now = Carbon::now();
        $result = [];
        foreach ($usernames as $username) {
            $user = strtolower(trim($username));
            if ($user === '' || isset($result[$user])) {
                continue;
            }
            $grants = null;
            foreach ($paths as $path) {
                if ($this->scope->isInert($path)) {
                    $result[$user][$path] = false;

                    continue;
                }
                if ($this->ownerReach->principalReachesPath($user, $path)) {
                    $result[$user][$path] = true;

                    continue;
                }
                $grants ??= $this->activeGrantsOf($user);
                $result[$user][$path] = $this->anyGrantCovers($grants, $path, $now);
            }
        }

        return $result;
    }

    /**
     * Whether an active Team grant for `$slug` already covers `$path`.
     */
    public function teamGrantCovers(string $slug, string $path): bool
    {
        $grants = DriveShareGrant::query()
            ->with('share')
            ->where('grantee_type', 'group')
            ->where('grantee_group', $slug)
            ->where('status', 'active')
            ->get();

        return ! $this->scope->isInert($path) && $this->anyGrantCovers($grants, $path, Carbon::now());
    }

    /**
     * @return Collection<int, DriveShareGrant>
     */
    private function activeGrantsOf(string $user): Collection
    {
        $slugs = $this->groups->allowedGroupSlugs($user);

        return DriveShareGrant::query()
            ->with('share')
            ->where('status', 'active')
            ->where(function ($query) use ($user, $slugs): void {
                $query->where(fn ($q) => $q->where('grantee_type', 'user')->where('grantee_user', $user));
                if ($slugs !== []) {
                    $query->orWhere(fn ($q) => $q->where('grantee_type', 'group')->whereIn('grantee_group', $slugs));
                }
            })
            ->get();
    }

    /**
     * @param  Collection<int, DriveShareGrant>  $grants
     */
    private function anyGrantCovers(Collection $grants, string $path, Carbon $now): bool
    {
        foreach ($grants as $grant) {
            $kind = (string) $grant->grantee_type === 'group' ? 'group' : 'user';
            if ($this->grants->candidateFromGrant($grant, $path, $now, $kind) !== null) {
                return true;
            }
        }

        return false;
    }
}
