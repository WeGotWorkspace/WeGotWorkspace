<?php

declare(strict_types=1);

namespace App\Services\Auth;

use App\Models\ApiRefreshToken;
use App\Models\User;
use Closure;
use Illuminate\Support\Str;

final class RefreshTokenRepository
{
    /** Seconds after a rotation during which a still-live successor is replayed. */
    public const ROTATION_GRACE_SECONDS = 60;

    public function __construct() {}

    public static function hashToken(string $token): string
    {
        return hash('sha256', $token);
    }

    public function refreshTtl(): int
    {
        return max(3600, (int) config('wgw.jwt.refresh_ttl'));
    }

    /**
     * @param  'guest'|'user'|'admin'  $role
     */
    public function issue(string $username, string $role, ?string $familyId = null, ?int $epoch = null): string
    {
        $this->cleanupExpired();

        return $this->store($username, $role, $familyId, $epoch ?? $this->userEpoch($username));
    }

    /**
     * Insert the successor for a rotation. consume() already swept, and this
     * runs inside that transaction, so it must not sweep again.
     */
    public function issueRotated(string $username, string $role, string $familyId, int $epoch): string
    {
        return $this->store($username, $role, $familyId, $epoch);
    }

    /**
     * The session an installed web app may fork from this token, or null.
     *
     * iOS and macOS copy the browser's cookies once when a page is added to the
     * Home Screen or Dock, so the app starts with a snapshot of the browser's
     * refresh token. Redeeming that copy would share one family between two
     * cookie jars, and the first rotation by either would make the other's next
     * refresh look like theft. A fork leaves the presented token alone.
     *
     * A live token may fork. A rotated one may fork only inside the grace
     * window while its successor is live: outside it, the copy is stale and
     * the app signs in. Unlike consume(), a refused fork revokes nothing, so a
     * stale copy does not sign the browser out.
     *
     * @return array{username: string, family_id: string, epoch: int}|null
     */
    public function forkable(string $token): ?array
    {
        $this->cleanupExpired();
        $row = ApiRefreshToken::query()->where('token_hash', self::hashToken($token))->first();
        // A share guest has no installed app to restore.
        if ($row === null || (int) $row->expires_at <= time() || (string) $row->role === 'guest') {
            return null;
        }
        $familyId = is_string($row->family_id) ? $row->family_id : '';
        if ($familyId === '') {
            return null;
        }
        if ((int) $row->revoked === 1 && ! ($this->withinGrace($row) && $this->liveSuccessor($row) !== null)) {
            return null;
        }

        return [
            'username' => (string) $row->username,
            'family_id' => $familyId,
            'epoch' => (int) $row->access_token_epoch,
        ];
    }

    /**
     * Start a new family for a fork. It keeps the parent's epoch, so a sign-out
     * everywhere that landed since still refuses it.
     *
     * @param  'guest'|'user'|'admin'  $role
     */
    public function issueForked(string $username, string $role, string $parentFamilyId, int $epoch): string
    {
        return $this->store($username, $role, null, $epoch, $parentFamilyId);
    }

    /**
     * users.access_token_epoch the refresh token was minted under, or null when unknown.
     */
    public function epochFor(string $token): ?int
    {
        $epoch = ApiRefreshToken::query()->where('token_hash', self::hashToken($token))->value('access_token_epoch');

        return $epoch === null ? null : (int) $epoch;
    }

    /**
     * Redeem a refresh token. A live token is rotated through $issueSuccessor.
     * Presenting it again while that successor is still live, inside the grace
     * window, returns the same successor. The replay is not consumed, so two
     * holders can stay in step until the successor is rotated or revoked.
     * After that, a later presentation revokes the family.
     *
     * @param  Closure(string, string, int): string  $issueSuccessor  (username, familyId, parent epoch): plaintext token
     * @return array{username: string, role: 'guest'|'user'|'admin', refresh_token: string}|null
     */
    public function consume(string $token, Closure $issueSuccessor): ?array
    {
        $this->cleanupExpired();
        $hash = self::hashToken($token);

        return ApiRefreshToken::query()->getConnection()->transaction(
            function () use ($hash, $issueSuccessor): ?array {
                $row = ApiRefreshToken::query()->where('token_hash', $hash)->lockForUpdate()->first();
                if ($row === null) {
                    return null;
                }
                if ((int) $row->expires_at <= time()) {
                    $row->delete();

                    return null;
                }
                if ((int) $row->revoked === 1) {
                    return $this->replayOrRevoke($row);
                }

                return $this->rotate($row, $issueSuccessor);
            },
        );
    }

    /**
     * End the login chain that presented this token, including a successor
     * issued for a response the client never received.
     */
    public function revoke(string $token): void
    {
        $row = ApiRefreshToken::query()->where('token_hash', self::hashToken($token))->first();
        if ($row !== null) {
            $this->revokeChain($row);
        }
        $this->cleanupExpired();
    }

    /**
     * Family (one sign-in session) of a plaintext refresh token, or null.
     */
    public function familyIdFor(string $token): ?string
    {
        $family = ApiRefreshToken::query()->where('token_hash', self::hashToken($token))->value('family_id');

        return is_string($family) && $family !== '' ? $family : null;
    }

    /**
     * True while the session still has an unrevoked, unexpired refresh token.
     * Sign-out, a revoked device (revokeFamily), and a password change
     * (revokeAllForUsername) all end it.
     */
    public function isFamilyLive(string $username, string $familyId): bool
    {
        if ($familyId === '') {
            return false;
        }

        return ApiRefreshToken::query()
            ->where('family_id', $familyId)
            ->where('username', $username)
            ->where('revoked', 0)
            ->where('expires_at', '>', time())
            ->exists();
    }

    public function revokeAllForUsername(string $username): void
    {
        $this->cleanupExpired();
        ApiRefreshToken::query()->where('username', $username)->update(['revoked' => 1]);
    }

    public function revokeFamily(string $familyId): void
    {
        if ($familyId === '') {
            return;
        }

        $this->cleanupExpired();
        $this->markFamilyRevoked($familyId);
    }

    /**
     * End one sign-in session of $username (sign-out with a session-bound
     * access token): a family id of another user is left alone.
     */
    public function revokeFamilyOf(string $username, string $familyId): void
    {
        if ($familyId === '') {
            return;
        }

        $this->cleanupExpired();
        ApiRefreshToken::query()
            ->where('family_id', $familyId)
            ->where('username', $username)
            ->update(['revoked' => 1]);
    }

    /**
     * @param  Closure(string, string, int): string  $issueSuccessor
     * @return array{username: string, role: 'guest'|'user'|'admin', refresh_token: string}|null
     */
    private function rotate(ApiRefreshToken $row, Closure $issueSuccessor): ?array
    {
        $familyId = $this->familyIdOf($row);
        $plain = $issueSuccessor((string) $row->username, $familyId, (int) $row->access_token_epoch);
        $successorHash = self::hashToken($plain);
        $claimed = ApiRefreshToken::query()
            ->where('token_hash', $row->token_hash)
            ->where('revoked', 0)
            ->update([
                'revoked' => 1,
                'rotated_at' => time(),
                'successor_hash' => $successorHash,
                'successor_token' => ApiRefreshToken::sealSuccessorToken($plain),
                'family_id' => $familyId,
            ]);

        if ($claimed !== 1) {
            return $this->loseRotationRace($row->token_hash, $successorHash);
        }
        $parentFamilyId = $row->parent_family_id;
        if (is_string($parentFamilyId) && $parentFamilyId !== '') {
            ApiRefreshToken::query()->where('token_hash', $successorHash)->update(['parent_family_id' => $parentFamilyId]);
        }

        $successor = ApiRefreshToken::query()->where('token_hash', $successorHash)->first();

        return $successor === null ? null : $this->pairFrom($successor, $plain);
    }

    /**
     * The conditional claim lost. On MySQL, lockForUpdate() makes this unreachable:
     * a concurrent revoker commits before the lock, and the first read already
     * sees revoked = 1. SQLite ignores that row lock, so two writers can both
     * pass the first read and the second update matches zero rows. Drop the
     * orphan successor and take the replay-or-revoke path.
     *
     * @return array{username: string, role: 'guest'|'user'|'admin', refresh_token: string}|null
     */
    private function loseRotationRace(string $presentedHash, string $orphanHash): ?array
    {
        ApiRefreshToken::query()->where('token_hash', $orphanHash)->delete();
        $fresh = ApiRefreshToken::query()->where('token_hash', $presentedHash)->lockForUpdate()->first();
        if ($fresh === null || (int) $fresh->revoked !== 1) {
            return null;
        }

        return $this->replayOrRevoke($fresh);
    }

    /**
     * @return array{username: string, role: 'guest'|'user'|'admin', refresh_token: string}|null
     */
    private function replayOrRevoke(ApiRefreshToken $row): ?array
    {
        if ($this->withinGrace($row)) {
            $successor = $this->liveSuccessor($row);
            $plain = $row->openSuccessorToken();
            if ($successor !== null && is_string($plain) && hash_equals($successor->token_hash, self::hashToken($plain))) {
                return $this->pairFrom($successor, $plain);
            }
        }

        $this->revokePresentedFamily($row);

        return null;
    }

    /**
     * Reuse outside the grace window is theft: end the family and every session
     * forked from it, so detected theft also ends sessions forked from the family.
     */
    private function revokePresentedFamily(ApiRefreshToken $row): void
    {
        $familyId = is_string($row->family_id) ? $row->family_id : '';
        if ($familyId !== '') {
            $this->markFamilyAndForksRevoked($familyId);

            return;
        }

        $this->revokeAllForUsername((string) $row->username);
    }

    private function liveSuccessor(ApiRefreshToken $row): ?ApiRefreshToken
    {
        $hash = $row->successor_hash;
        if (! is_string($hash) || $hash === '') {
            return null;
        }

        $successor = ApiRefreshToken::query()->where('token_hash', $hash)->first();
        if ($successor === null || (int) $successor->revoked === 1 || (int) $successor->expires_at <= time()) {
            return null;
        }

        return $successor;
    }

    private function withinGrace(ApiRefreshToken $row): bool
    {
        if ($row->rotated_at === null) {
            return false;
        }

        return time() - (int) $row->rotated_at <= self::ROTATION_GRACE_SECONDS;
    }

    private function familyIdOf(ApiRefreshToken $row): string
    {
        $familyId = $row->family_id;

        return is_string($familyId) && $familyId !== '' ? $familyId : (string) Str::ulid();
    }

    /**
     * @return array{username: string, role: 'guest'|'user'|'admin', refresh_token: string}|null
     */
    private function pairFrom(ApiRefreshToken $successor, string $refreshToken): ?array
    {
        $role = (string) $successor->role;
        if (! in_array($role, ['guest', 'user', 'admin'], true)) {
            return null;
        }

        return [
            'username' => (string) $successor->username,
            'role' => $role,
            'refresh_token' => $refreshToken,
        ];
    }

    private function markFamilyRevoked(string $familyId): void
    {
        ApiRefreshToken::query()->where('family_id', $familyId)->update(['revoked' => 1]);
    }

    private function markFamilyAndForksRevoked(string $familyId): void
    {
        $seen = [];
        $pending = [$familyId];
        while ($pending !== []) {
            $seen = [...$seen, ...$pending];
            ApiRefreshToken::query()->whereIn('family_id', $pending)->update(['revoked' => 1]);
            $pending = ApiRefreshToken::query()
                ->whereIn('parent_family_id', $pending)
                ->whereNotIn('family_id', $seen)
                ->distinct()
                ->pluck('family_id')
                ->filter(fn (mixed $id): bool => is_string($id) && $id !== '')
                ->values()
                ->all();
        }
    }

    private function revokeChain(ApiRefreshToken $row): void
    {
        $familyId = is_string($row->family_id) ? $row->family_id : '';
        if ($familyId !== '') {
            $this->markFamilyRevoked($familyId);

            return;
        }

        $hashes = [(string) $row->token_hash];
        if (is_string($row->successor_hash) && $row->successor_hash !== '') {
            $hashes[] = $row->successor_hash;
        }
        ApiRefreshToken::query()->whereIn('token_hash', $hashes)->update(['revoked' => 1]);
    }

    private function store(string $username, string $role, ?string $familyId, int $epoch, ?string $parentFamilyId = null): string
    {
        $token = bin2hex(random_bytes(32));
        $familyId = $familyId !== null && $familyId !== '' ? $familyId : (string) Str::ulid();

        ApiRefreshToken::query()->updateOrInsert(
            ['token_hash' => self::hashToken($token)],
            [
                'username' => $username,
                'role' => $role,
                'expires_at' => time() + $this->refreshTtl(),
                'revoked' => 0,
                'created_at' => time(),
                'family_id' => $familyId,
                'rotated_at' => null,
                'successor_hash' => null,
                'successor_token' => null,
                'access_token_epoch' => $epoch,
                'parent_family_id' => $parentFamilyId,
            ],
        );

        return $token;
    }

    private function userEpoch(string $username): int
    {
        return (int) User::query()->where('username', $username)->value('access_token_epoch');
    }

    private function cleanupExpired(): void
    {
        $now = time();
        ApiRefreshToken::query()->where('expires_at', '<=', $now)->delete();
        ApiRefreshToken::query()
            ->whereNotNull('successor_token')
            ->where('rotated_at', '<', $now - self::ROTATION_GRACE_SECONDS)
            ->update(['successor_token' => null]);
    }
}
