<?php

declare(strict_types=1);

namespace App\Services\Auth\Policy;

use App\Models\AppSetting;
use App\Models\User;
use App\Models\UserMfa;
use App\Services\Auth\AdminRoleResolver;
use Illuminate\Support\Carbon;

/**
 * The admin security policy of this install (#3049). One install is one tenant
 * on SaaS, so the `app_settings` rows are the per-tenant policy.
 *
 * - Two-factor: `off | admins | everyone`. Covers enabled local users only:
 *   federated people and invited guests have no local password.
 * - Protocol sign-in (DAV Basic and Meet Basic): `account_password_allowed |
 *   app_passwords_only | off`.
 *
 * Each policy's deadline is the moment it last became stricter plus the grace
 * days. Admins keep their own two-factor deadline, from when the policy first
 * left `off`: going from `admins` to `everyone` never reopens it. Before the
 * deadline the setup step can be skipped and the account password still
 * works over DAV.
 *
 * Bound `scoped`: a request reads the policy once and sees one consistent
 * policy. `SecurityPolicyWriter` forgets the instance after a save.
 */
final class SecurityPolicy
{
    public const string TWO_FACTOR = 'two_factor_policy';

    public const string PROTOCOL = 'protocol_sign_in_policy';

    public const string GRACE_DAYS = 'security_policy_grace_days';

    public const string TWO_FACTOR_SINCE = 'two_factor_policy_since';

    public const string PROTOCOL_SINCE = 'protocol_sign_in_policy_since';

    /** When the two-factor policy left `off`: the start of the admins' grace. */
    public const string TWO_FACTOR_ADMINS_SINCE = 'two_factor_admins_since';

    public const string TWO_FACTOR_OFF = 'off';

    public const string TWO_FACTOR_ADMINS = 'admins';

    public const string TWO_FACTOR_EVERYONE = 'everyone';

    public const string PROTOCOL_ACCOUNT_PASSWORD = 'account_password_allowed';

    public const string PROTOCOL_APP_PASSWORDS = 'app_passwords_only';

    public const string PROTOCOL_OFF = 'off';

    /** Strictest last: the index is the strictness. */
    public const array TWO_FACTOR_VALUES = [self::TWO_FACTOR_OFF, self::TWO_FACTOR_ADMINS, self::TWO_FACTOR_EVERYONE];

    public const array PROTOCOL_VALUES = [self::PROTOCOL_ACCOUNT_PASSWORD, self::PROTOCOL_APP_PASSWORDS, self::PROTOCOL_OFF];

    public const int DEFAULT_GRACE_DAYS = 7;

    public const int MAX_GRACE_DAYS = 90;

    /** @var array<string, mixed>|null */
    private ?array $values = null;

    public function __construct(private AdminRoleResolver $admins) {}

    public function twoFactor(): string
    {
        $value = $this->read(self::TWO_FACTOR);

        return in_array($value, self::TWO_FACTOR_VALUES, true) ? $value : self::TWO_FACTOR_OFF;
    }

    public function protocol(): string
    {
        $value = $this->read(self::PROTOCOL);

        return in_array($value, self::PROTOCOL_VALUES, true) ? $value : self::PROTOCOL_ACCOUNT_PASSWORD;
    }

    public function graceDays(): int
    {
        return self::normalizeGraceDays($this->read(self::GRACE_DAYS));
    }

    /** The deadline for people the policy newly covers; admins may have an earlier one. */
    public function twoFactorDeadline(): ?Carbon
    {
        return $this->twoFactor() === self::TWO_FACTOR_OFF ? null : $this->deadline(self::TWO_FACTOR_SINCE);
    }

    /**
     * This user's two-factor deadline: an admin's started when the policy left
     * `off`, so a later switch from `admins` to `everyone` does not move it.
     */
    public function twoFactorDeadlineFor(string $username): ?Carbon
    {
        $deadline = $this->twoFactorDeadline();
        if ($deadline === null || ! is_string($this->read(self::TWO_FACTOR_ADMINS_SINCE))
            || ! $this->admins->isAdmin(strtolower(trim($username)))) {
            return $deadline;
        }
        $admins = $this->deadline(self::TWO_FACTOR_ADMINS_SINCE);

        return $admins->lessThan($deadline) ? $admins : $deadline;
    }

    /** Only `app_passwords_only` has a deadline; `off` refuses at once. */
    public function protocolDeadline(): ?Carbon
    {
        return $this->protocol() === self::PROTOCOL_APP_PASSWORDS ? $this->deadline(self::PROTOCOL_SINCE) : null;
    }

    public function protocolOff(): bool
    {
        return $this->protocol() === self::PROTOCOL_OFF;
    }

    /**
     * Whether the two-factor policy asks this user to set it up. Does not look
     * at whether they already have it on.
     */
    public function coversTwoFactor(string $username): bool
    {
        $policy = $this->twoFactor();
        if ($policy === self::TWO_FACTOR_OFF) {
            return false;
        }
        $user = User::query()->where('username', strtolower(trim($username)))->first(['username', 'enabled', 'origin']);
        if ($user === null || ! $user->isEnabled() || ($user->origin ?? User::ORIGIN_LOCAL) !== User::ORIGIN_LOCAL) {
            return false;
        }

        return $policy === self::TWO_FACTOR_EVERYONE || $this->admins->isAdmin((string) $user->username);
    }

    public function twoFactorGraceOver(string $username): bool
    {
        return self::passed($this->twoFactorDeadlineFor($username));
    }

    /**
     * Whether DAV and Meet Basic refuse the account password of this user, who
     * does not have two-factor on: `app_passwords_only` after its deadline, or
     * a two-factor policy that covers them after its deadline.
     */
    public function refusesAccountPassword(string $username): bool
    {
        if ($this->protocol() !== self::PROTOCOL_ACCOUNT_PASSWORD && self::passed($this->protocolDeadline() ?? Carbon::now())) {
            return true;
        }

        return $this->coversTwoFactor($username) && $this->twoFactorGraceOver($username);
    }

    /**
     * Whether this user may only continue by setting up two-factor: covered,
     * past their deadline, and without it on. Refresh and fork refuse them, so
     * they meet the setup step at the password step. Free while the policy is off.
     */
    public function requiresSetupNow(string $username): bool
    {
        if (! $this->coversTwoFactor($username) || ! $this->twoFactorGraceOver($username)) {
            return false;
        }

        return ! UserMfa::query()
            ->where('username', strtolower(trim($username)))
            ->whereNotNull('enabled_at')
            ->exists();
    }

    public static function normalizeGraceDays(mixed $value): int
    {
        if (! is_numeric($value)) {
            return self::DEFAULT_GRACE_DAYS;
        }

        return max(0, min(self::MAX_GRACE_DAYS, (int) $value));
    }

    private static function passed(?Carbon $deadline): bool
    {
        return $deadline !== null && ! Carbon::now()->lessThan($deadline);
    }

    private function deadline(string $sinceKey): Carbon
    {
        // No start stored (a value written around the writer): no grace, fail closed.
        $since = $this->read($sinceKey);
        $start = is_string($since) && $since !== '' ? Carbon::parse($since) : Carbon::createFromTimestamp(0);

        return $start->copy()->addDays($this->graceDays());
    }

    private function read(string $key): mixed
    {
        if ($this->values === null) {
            $this->values = [];
            $rows = AppSetting::query()
                ->whereIn('name', [self::TWO_FACTOR, self::PROTOCOL, self::GRACE_DAYS, self::TWO_FACTOR_SINCE, self::TWO_FACTOR_ADMINS_SINCE, self::PROTOCOL_SINCE])
                ->get(['name', 'value']);
            foreach ($rows as $row) {
                $this->values[(string) $row->name] = AppSetting::decodeValue((string) $row->value);
            }
        }

        return $this->values[$key] ?? null;
    }
}
