<?php

declare(strict_types=1);

namespace App\Services\Jmap\FileShares;

use App\Models\DriveShare;
use App\Models\DriveShareGrant;
use App\Models\JmapFileShareState;
use App\Services\Drive\DriveShareGrantVisibility;
use App\Services\Drive\DriveShareService;
use App\Services\Jmap\JmapRequestContext;
use Illuminate\Support\Carbon;

/**
 * The FileShare state of one user (#3223): a digest of every share the user owns and every
 * share granted to them, each with a short version. The selection is the one the reads use
 * ({@see DriveShareService::ownedLiveShares()} and {@see DriveShareService::sharedWithMeGrants()}),
 * so the state never covers a share the user cannot read, and anything that changes what a
 * read returns changes the state: a share edited, created or revoked, a grant or invitation
 * added, changed, resent or removed, a share that expired, an owner who lost reach, a grant
 * hidden by Epic #1915, a Team membership that brings or drops a group grant.
 *
 * The state carries no name, path or address: it is a hash. States handed to a client are
 * kept with their versions in `jmap_file_share_states`, so FileShare/changes can diff. The
 * newest {@see self::KEEP} per user are kept; an older one answers `cannotCalculateChanges`.
 */
final class FileShareState
{
    public const KEEP = 20;

    private const PREFIX = 'fs1-';

    public function __construct(
        private readonly DriveShareService $shares,
        private readonly DriveShareGrantVisibility $grantVisibility,
        private readonly JmapRequestContext $context,
    ) {}

    public function current(string $username): FileShareSnapshot
    {
        $user = strtolower(trim($username));

        return $this->context->remember('fileshare.state:'.$user, fn (): FileShareSnapshot => $this->compute($user));
    }

    /**
     * The state after a write in the same call: never the value read before it.
     */
    public function fresh(string $username): FileShareSnapshot
    {
        $this->context->forget('fileshare.state:'.strtolower(trim($username)));

        return $this->current($username);
    }

    /**
     * Keeps this state so a later FileShare/changes can start from it.
     */
    public function remember(string $username, FileShareSnapshot $snapshot): void
    {
        $user = strtolower(trim($username));
        $inserted = JmapFileShareState::query()->insertOrIgnore([
            'username' => $user,
            'state' => $snapshot->state,
            'versions' => json_encode($snapshot->versions, JSON_THROW_ON_ERROR),
            'created_at' => Carbon::now(),
        ]);
        if ($inserted === 0) {
            return;
        }
        $keep = JmapFileShareState::query()
            ->where('username', $user)
            ->orderByDesc('id')
            ->limit(self::KEEP)
            ->pluck('id')
            ->all();
        JmapFileShareState::query()
            ->where('username', $user)
            ->whereNotIn('id', $keep)
            ->delete();
    }

    /**
     * The versions of a state this user was handed, or null when it is unknown or too old.
     *
     * @return array<string, string>|null
     */
    public function versionsAt(string $username, string $state): ?array
    {
        if (! str_starts_with($state, self::PREFIX)) {
            return null;
        }
        $row = JmapFileShareState::query()
            ->where('username', strtolower(trim($username)))
            ->where('state', $state)
            ->first(['versions']);
        if ($row === null) {
            return null;
        }
        $versions = json_decode((string) $row->versions, true);
        if (! is_array($versions)) {
            return null;
        }

        $map = [];
        foreach ($versions as $id => $version) {
            $map[(string) $id] = (string) $version;
        }

        return $map;
    }

    private function compute(string $username): FileShareSnapshot
    {
        $versions = [];
        $owned = $this->shares->ownedLiveShares($username);
        $grantsByShare = $this->grantsByShare(array_map(static fn (DriveShare $share): string => (string) $share->id, $owned));
        foreach ($owned as $share) {
            $parts = ['owner', ...self::shareParts($share)];
            foreach ($grantsByShare[(string) $share->id] ?? [] as $grant) {
                if ($grant->grantee_type !== 'email' && ! $this->grantVisibility->isVisible($grant, $share)) {
                    continue;
                }
                $parts[] = self::grantPart($grant);
            }
            $versions[(string) $share->id] = self::hash($parts);
        }

        foreach ($this->shares->sharedWithMeGrants($username) as $selected) {
            $id = (string) $selected['share']->id;
            if (isset($versions[$id])) {
                continue;
            }
            $versions[$id] = self::hash([
                'member',
                ...self::shareParts($selected['share']),
                self::grantPart($selected['grant']),
                (string) $selected['viaGroup'],
            ]);
        }

        ksort($versions, SORT_STRING);

        return new FileShareSnapshot(self::PREFIX.substr(hash('sha256', json_encode($versions, JSON_THROW_ON_ERROR)), 0, 32), $versions);
    }

    /**
     * Every grant and pending invitation of the owner's shares, in one read.
     *
     * @param  list<string>  $shareIds
     * @return array<string, list<DriveShareGrant>>
     */
    private function grantsByShare(array $shareIds): array
    {
        if ($shareIds === []) {
            return [];
        }
        $byShare = [];
        foreach (DriveShareGrant::query()
            ->whereIn('share_id', $shareIds)
            ->where(function ($query): void {
                $query->where(function ($members): void {
                    $members->whereIn('grantee_type', ['user', 'group'])->where('status', 'active');
                })->orWhere(function ($invites): void {
                    $invites->where('grantee_type', 'email')->where('status', 'pending');
                });
            })
            ->orderBy('id')
            ->get() as $grant) {
            $byShare[(string) $grant->share_id][] = $grant;
        }

        return $byShare;
    }

    /**
     * @return list<string>
     */
    private static function shareParts(DriveShare $share): array
    {
        return [
            (string) $share->path,
            (string) $share->kind,
            (string) $share->default_access,
            (string) $share->expires_at?->toISOString(),
            (string) $share->updated_at?->toISOString(),
            $share->password_hash !== null && $share->password_hash !== '' ? 'p' : '',
            (string) $share->public_token_hash,
        ];
    }

    private static function grantPart(DriveShareGrant $grant): string
    {
        return implode('|', [
            (string) $grant->id,
            (string) $grant->grantee_type,
            (string) $grant->access,
            (string) $grant->status,
            (string) $grant->updated_at?->toISOString(),
            (string) $grant->invite_expires_at?->toISOString(),
            (string) $grant->invite_token_hash,
        ]);
    }

    /**
     * @param  list<string>  $parts
     */
    private static function hash(array $parts): string
    {
        return substr(hash('sha256', implode("\n", $parts)), 0, 16);
    }
}
