<?php

declare(strict_types=1);

namespace App\Services\Drive;

use App\Models\DriveShare;
use App\Models\DriveShareGrant;

/**
 * Grants made while sending a chat message with Drive files (#1625). Runs inside the caller's
 * transaction and sends nothing: the caller sends the Drive notices after it commits.
 *
 * - The caller's own `member` share on the path is reused only while it is not revoked, has no
 *   expiry and no password. Otherwise a new share is created, so new grants never inherit an
 *   expiry. One file attached five times leaves one share.
 * - Never lowers access: an existing active grant at the same or a higher level is left alone
 *   ({@see DriveShareAccess::rank()}). A grant in any other status takes the new level as is,
 *   because the merge sets it active again.
 */
final class DriveShareChatGrants
{
    public function __construct(
        private readonly DriveShareService $shares,
        private readonly DriveShareGrantWriter $grantWriter,
        private readonly DriveShareChangeRecorder $changes,
        private readonly DriveSharePathScope $scope,
    ) {}

    /**
     * @param  array<string, string>  $grants  principal key (`username` or `groups/{slug}`) => `view`|`edit`
     * @return array{share: DriveShare, notify: list<string>} usernames newly given access by a per-person grant
     */
    public function apply(string $caller, string $path, array $grants): array
    {
        $caller = strtolower(trim($caller));
        $path = $this->scope->normalize($path);
        $share = $this->reusableShare($caller, $path);
        $existing = $share === null ? [] : $this->existingGrants($share);

        $filtered = [];
        $notify = [];
        foreach ($grants as $principal => $access) {
            $principal = (string) $principal;
            $current = $existing[$principal] ?? null;
            $isActive = $current !== null && $current->status === 'active';
            if ($isActive && DriveShareAccess::rank((string) $current->access) >= DriveShareAccess::rank($access)) {
                continue;
            }
            $filtered[$principal] = ['access' => $access];
            if (! $isActive && ! str_starts_with($principal, 'groups/')) {
                $notify[] = $principal;
            }
        }

        if ($share === null) {
            $created = $this->shares->createShare($caller, [
                'path' => $path,
                'kind' => 'member',
                'defaultAccess' => DriveShareAccess::VIEW,
                'shareWith' => $filtered,
            ], false);
            $share = DriveShare::query()->findOrFail((string) $created['id']);
        } elseif ($filtered !== []) {
            $this->grantWriter->mergeShareWith($share, $filtered, $caller);
            $this->changes->record($path);
            $share->refresh();
        }

        return ['share' => $share, 'notify' => $notify];
    }

    private function reusableShare(string $caller, string $path): ?DriveShare
    {
        return DriveShare::query()
            ->where('owner_username', $caller)
            ->where('path', $path)
            ->where('kind', 'member')
            ->whereNull('revoked_at')
            ->whereNull('expires_at')
            ->whereNull('password_hash')
            ->orderBy('created_at')
            ->lockForUpdate()
            ->first();
    }

    /**
     * @return array<string, DriveShareGrant> principal key => grant
     */
    private function existingGrants(DriveShare $share): array
    {
        $existing = [];
        foreach (DriveShareGrant::query()->where('share_id', $share->id)->get() as $grant) {
            if ($grant->grantee_type === 'user' && is_string($grant->grantee_user)) {
                $existing[strtolower($grant->grantee_user)] = $grant;
            } elseif ($grant->grantee_type === 'group' && is_string($grant->grantee_group)) {
                $existing['groups/'.$grant->grantee_group] = $grant;
            }
        }

        return $existing;
    }
}
