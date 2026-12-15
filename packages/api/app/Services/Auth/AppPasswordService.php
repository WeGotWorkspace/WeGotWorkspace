<?php

declare(strict_types=1);

namespace App\Services\Auth;

use App\Exceptions\ApiHttpException;
use App\Models\AppPassword;
use App\Models\User;
use Illuminate\Support\Carbon;

/**
 * Named app passwords for DAV and Meet Basic sign-in (#2271).
 *
 * The plaintext is 16 random lowercase letters (about 75 bits), returned once.
 * Only {@see hashNormalized()} hashes it, after whitespace is stripped, so a
 * password typed in groups of four matches. A match is one indexed lookup on
 * (username, token_hash); nothing about an app password goes into the DAV verified-password
 * memory.
 */
final class AppPasswordService
{
    public const int LENGTH = 16;

    /** Active app passwords one user may hold. */
    public const int MAX_ACTIVE = 50;

    /** `last_used_at` is written at most once per this many seconds per row. */
    public const int TOUCH_INTERVAL_SECONDS = 300;

    private const string ALPHABET = 'abcdefghijklmnopqrstuvwxyz';

    private const int CLIENT_MAX = 120;

    public function __construct(private ScopeOwners $owners) {}

    /**
     * The only place an app password is hashed. Whitespace is stripped first, so
     * `abcd efgh ijkl mnop` and `abcdefghijklmnop` hash the same.
     */
    public static function hashNormalized(string $password): string
    {
        return hash('sha256', self::normalize($password));
    }

    /**
     * True when the string could be an app password after whitespace is stripped.
     */
    public static function isShaped(string $password): bool
    {
        return preg_match('/^[a-z]{'.self::LENGTH.'}$/', self::normalize($password)) === 1;
    }

    private static function normalize(string $password): string
    {
        return (string) preg_replace('/\s+/', '', $password);
    }

    /**
     * @return list<array{id: int, name: string, createdAt: string, lastUsedAt: string|null, lastUsedClient: string|null, scope: array{apps: list<string>|null, owner: string|null, ownerName: string|null}, available: bool}>
     */
    public function listFor(string $username): array
    {
        $rows = AppPassword::query()
            ->where('username', $this->user($username))
            ->whereNull('revoked_at')
            ->orderByDesc('id')
            ->get();

        return array_values(array_map(
            fn (AppPassword $row): array => $this->summary($row, $this->isAvailable($row)),
            $rows->all(),
        ));
    }

    /**
     * @return array{appPassword: array{id: int, name: string, createdAt: string, lastUsedAt: string|null, lastUsedClient: string|null, scope: array{apps: list<string>|null, owner: string|null, ownerName: string|null}, available: bool}, password: string}
     */
    public function create(string $username, string $name, ?AppPasswordScope $scope = null): array
    {
        $username = $this->user($username);
        // App passwords open DAV and Meet Basic; an invited guest (Epic #2840) has neither.
        if (User::query()->where('username', $username)->where('origin', User::ORIGIN_GUEST)->exists()) {
            throw new ApiHttpException(403, 'Invited guests cannot create app passwords.', 'forbidden');
        }
        $scope = $this->checkedScope($username, $scope ?? AppPasswordScope::all());
        $active = AppPassword::query()->where('username', $username)->whereNull('revoked_at')->count();
        if ($active >= self::MAX_ACTIVE) {
            throw new ApiHttpException(422, 'Revoke an app password before you create another one.', 'app_password_limit');
        }

        $plain = $this->generate();
        $row = AppPassword::query()->create([
            'username' => $username,
            'name' => $name,
            'token_hash' => self::hashNormalized($plain),
            'created_at' => Carbon::now(),
            'apps' => $scope->stored(),
            'owner' => $scope->owner,
        ]);

        return ['appPassword' => $this->summary($row, true), 'password' => $plain];
    }

    public function revoke(string $username, int $id): void
    {
        $updated = AppPassword::query()
            ->whereKey($id)
            ->where('username', $this->user($username))
            ->whereNull('revoked_at')
            ->update(['revoked_at' => Carbon::now()]);
        if ($updated === 0) {
            throw new ApiHttpException(404, 'App password not found.', 'not_found');
        }
    }

    public function revokeAll(string $username): void
    {
        AppPassword::query()
            ->where('username', $this->user($username))
            ->whereNull('revoked_at')
            ->update(['revoked_at' => Carbon::now()]);
    }

    /**
     * Removes every row of a deleted account, so a later account with the same
     * username starts without them.
     */
    public function forgetUser(string $username): void
    {
        AppPassword::query()->where('username', $this->user($username))->delete();
    }

    /**
     * True for an active app password of this user.
     */
    public function matches(string $username, string $password, ?string $client): bool
    {
        return $this->match($username, $password, $client) !== null;
    }

    /**
     * The active app password of this user that the string belongs to, or null.
     * Records the client at most once per {@see TOUCH_INTERVAL_SECONDS}.
     */
    public function match(string $username, string $password, ?string $client): ?AppPassword
    {
        if (! self::isShaped($password)) {
            return null;
        }

        $hash = self::hashNormalized($password);
        $row = AppPassword::query()
            ->where('username', $this->user($username))
            ->where('token_hash', $hash)
            ->whereNull('revoked_at')
            ->first(['id', 'token_hash', 'apps', 'owner']);
        if ($row === null || ! hash_equals((string) $row->token_hash, $hash)) {
            return null;
        }

        $now = Carbon::now();
        AppPassword::query()
            ->whereKey($row->id)
            ->where(static function ($query) use ($now): void {
                $query->whereNull('last_used_at')
                    ->orWhere('last_used_at', '<=', $now->copy()->subSeconds(self::TOUCH_INTERVAL_SECONDS));
            })
            ->update(['last_used_at' => $now, 'last_used_client' => $this->clientLabel($client)]);

        return $row;
    }

    /**
     * The apps must be known ones, and the owner (the person's own things or a Team's) one the
     * person can reach.
     */
    private function checkedScope(string $username, AppPasswordScope $scope): AppPasswordScope
    {
        if ($scope->apps !== null && ! AppPasswordScope::knowsApps($scope->apps)) {
            throw new ApiHttpException(422, 'Unknown app in the scope.', 'app_password_scope_invalid', ['scope']);
        }
        if ($scope->owner !== null && ! $this->owners->reaches($username, $scope->owner)) {
            throw new ApiHttpException(422, 'That is not something you can limit a password to.', 'app_password_scope_invalid', ['scope']);
        }

        return $scope;
    }

    private function generate(): string
    {
        $max = strlen(self::ALPHABET) - 1;
        $plain = '';
        for ($i = 0; $i < self::LENGTH; $i++) {
            $plain .= self::ALPHABET[random_int(0, $max)];
        }

        return $plain;
    }

    private function clientLabel(?string $client): ?string
    {
        $trimmed = trim((string) $client);

        return $trimmed === '' ? null : mb_substr($trimmed, 0, self::CLIENT_MAX);
    }

    private function user(string $username): string
    {
        return strtolower(trim($username));
    }

    /**
     * False once the person no longer reaches the owner the password is limited to (they left the
     * Team). The password then sees nothing.
     */
    private function isAvailable(AppPassword $row): bool
    {
        return $row->owner === null || $this->owners->reaches((string) $row->username, (string) $row->owner);
    }

    /**
     * @return array{id: int, name: string, createdAt: string, lastUsedAt: string|null, lastUsedClient: string|null, scope: array{apps: list<string>|null, owner: string|null, ownerName: string|null}, available: bool}
     */
    private function summary(AppPassword $row, bool $available): array
    {
        return [
            'id' => (int) $row->id,
            'name' => (string) $row->name,
            'createdAt' => $row->created_at?->toIso8601String() ?? '',
            'lastUsedAt' => $row->last_used_at?->toIso8601String(),
            'lastUsedClient' => $row->last_used_client,
            'scope' => [
                'apps' => $row->scope()->apps,
                'owner' => $row->owner,
                'ownerName' => $row->owner === null ? null : $this->owners->name((string) $row->owner),
            ],
            'available' => $available,
        ];
    }
}
