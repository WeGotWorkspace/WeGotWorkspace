<?php

declare(strict_types=1);

namespace App\Services\Auth\Policy;

use App\Events\EventDispatch;
use App\Exceptions\ApiHttpException;
use App\Models\AppPassword;
use App\Models\Principal;
use App\Models\SecurityPolicyChange;
use App\Models\User;
use App\Models\UserMfa;
use App\Services\Auth\AdminRoleResolver;
use App\Services\Notify\AppPasswordNeededNotify;
use Illuminate\Support\Carbon;

/**
 * What the admin Security pane reads and saves (#3049): the policy, who it
 * affects, and the recent changes. A save that makes the protocol policy
 * `app_passwords_only` leaves an inbox notice for everyone who signed in over
 * DAV or Meet with their account password in the last 30 days. A save that
 * makes the two-factor policy stricter leaves the same notice for the people
 * it covers without two-factor, whose account password stops working over DAV
 * after their deadline. One save sends each person one notice.
 *
 * @phpstan-type Person array{username: string, displayName: string, skips: int, lastSkippedAt: string|null}
 * @phpstan-type Impact array{twoFactorPending: list<Person>, davAccountPassword: list<Person>, davClients: list<Person>}
 */
final class SecurityPolicyAdmin
{
    public const int RECENT_DAYS = 30;

    public const int CHANGES_SHOWN = 20;

    public const string NOTICE_DOMAIN = 'security';

    public const string NOTICE_ACTION = 'app_password_needed';

    public function __construct(
        private SecurityPolicyWriter $writer,
        private AdminRoleResolver $admins,
        private EventDispatch $events,
    ) {}

    /**
     * @return array{twoFactor: string, protocolSignIn: string, graceDays: int, twoFactorDeadline: string|null, protocolDeadline: string|null, affected: Impact, changes: list<array{actor: string, setting: string, oldValue: string|null, newValue: string, at: string}>}
     */
    public function state(): array
    {
        $policy = new SecurityPolicy($this->admins);

        return [
            'twoFactor' => $policy->twoFactor(),
            'protocolSignIn' => $policy->protocol(),
            'graceDays' => $policy->graceDays(),
            'twoFactorDeadline' => self::iso($policy->twoFactorDeadline()),
            'protocolDeadline' => self::iso($policy->protocolDeadline()),
            'affected' => $this->impact($policy->twoFactor(), $policy->protocol()),
            'changes' => $this->changes(),
        ];
    }

    /**
     * What `state()` is made of without who it affects: the stored policy values and the
     * newest change id. Cheap enough for a push check; `affected` is left out because it
     * loads every local user and MFA row.
     *
     * @return array{twoFactor: string, protocolSignIn: string, graceDays: int, twoFactorDeadline: string|null, protocolDeadline: string|null, lastChangeId: int}
     */
    public function stateInputs(): array
    {
        $policy = new SecurityPolicy($this->admins);

        return [
            'twoFactor' => $policy->twoFactor(),
            'protocolSignIn' => $policy->protocol(),
            'graceDays' => $policy->graceDays(),
            'twoFactorDeadline' => self::iso($policy->twoFactorDeadline()),
            'protocolDeadline' => self::iso($policy->protocolDeadline()),
            'lastChangeId' => (int) SecurityPolicyChange::query()->max('id'),
        ];
    }

    /**
     * Who a policy affects: covered people without two-factor (with their
     * skips), people without two-factor who used the account password over DAV
     * or Meet in the last 30 days, and everyone whose DAV clients signed in at
     * all in that time (what `off` stops).
     *
     * @return Impact
     */
    public function impact(string $twoFactor, string $protocol): array
    {
        if (! in_array($twoFactor, SecurityPolicy::TWO_FACTOR_VALUES, true) || ! in_array($protocol, SecurityPolicy::PROTOCOL_VALUES, true)) {
            throw new ApiHttpException(422, 'Unknown policy value.', 'invalid_request');
        }
        $mfaOn = array_fill_keys(
            UserMfa::query()->whereNotNull('enabled_at')->pluck('username')->map(static fn ($u): string => strtolower((string) $u))->all(),
            true,
        );
        $since = Carbon::now()->subDays(self::RECENT_DAYS);
        $local = User::query()
            ->where('enabled', true)
            ->where(static fn ($q) => $q->where('origin', User::ORIGIN_LOCAL)->orWhereNull('origin'))
            ->orderBy('username')
            ->get(['username', 'is_admin', 'dav_password_used_at', 'mfa_setup_skips', 'mfa_setup_skipped_at']);

        $pending = [];
        $accountPassword = [];
        foreach ($local as $user) {
            $username = (string) $user->username;
            if (isset($mfaOn[$username])) {
                continue;
            }
            $covered = $twoFactor === SecurityPolicy::TWO_FACTOR_EVERYONE
                || ($twoFactor === SecurityPolicy::TWO_FACTOR_ADMINS && $user->is_admin === true);
            if ($covered) {
                $pending[] = $user;
            }
            $usedAt = $user->getAttribute('dav_password_used_at');
            if ($usedAt !== null && Carbon::parse((string) $usedAt)->greaterThanOrEqualTo($since)) {
                $accountPassword[] = $user;
            }
        }

        $davClients = [];
        if ($protocol === SecurityPolicy::PROTOCOL_OFF) {
            $appPasswordUsers = AppPassword::query()
                ->whereNull('revoked_at')
                ->where('last_used_at', '>=', $since)
                ->distinct()
                ->pluck('username')
                ->map(static fn ($u): string => strtolower((string) $u))
                ->all();
            $davClients = User::query()
                ->where('enabled', true)
                ->where(static fn ($q) => $q->whereIn('username', $appPasswordUsers)->orWhere('dav_password_used_at', '>=', $since))
                ->orderBy('username')
                ->get(['username', 'mfa_setup_skips', 'mfa_setup_skipped_at'])
                ->all();
        }

        return [
            'twoFactorPending' => $this->people($pending),
            'davAccountPassword' => $this->people($accountPassword),
            'davClients' => $this->people($davClients),
        ];
    }

    /**
     * @param  array{twoFactor?: mixed, protocolSignIn?: mixed, graceDays?: mixed}  $values
     * @return array{twoFactor: string, protocolSignIn: string, graceDays: int, twoFactorDeadline: string|null, protocolDeadline: string|null, affected: Impact, changes: list<array{actor: string, setting: string, oldValue: string|null, newValue: string, at: string}>}
     */
    public function save(array $values, string $actor): array
    {
        $proposed = SecurityPolicyWriter::validated($values);
        $twoFactor = $proposed[SecurityPolicy::TWO_FACTOR] ?? null;
        if ($twoFactor !== null && $twoFactor !== SecurityPolicy::TWO_FACTOR_OFF && ! $this->hasTwoFactor($actor)) {
            // Every value but off covers the admin who saves it.
            throw new ApiHttpException(409, 'Turn on two-factor sign-in for your own account first, in Settings → Security.', 'mfa_required_for_policy');
        }

        $twoFactorBefore = (new SecurityPolicy($this->admins))->twoFactor();
        $changed = $this->writer->save($values, $actor);
        $protocolNotice = in_array(SecurityPolicy::PROTOCOL, $changed, true)
            && ($proposed[SecurityPolicy::PROTOCOL] ?? null) === SecurityPolicy::PROTOCOL_APP_PASSWORDS;
        $twoFactorStricter = in_array(SecurityPolicy::TWO_FACTOR, $changed, true)
            && array_search($twoFactor, SecurityPolicy::TWO_FACTOR_VALUES, true) > array_search($twoFactorBefore, SecurityPolicy::TWO_FACTOR_VALUES, true);
        if ($protocolNotice || $twoFactorStricter) {
            $this->notifyAccountPasswordUsers($actor, $protocolNotice, $twoFactorStricter);
        }

        return $this->state();
    }

    /**
     * Tells each account-password user when only app passwords work for them:
     * the protocol deadline, their own two-factor deadline, whichever is first.
     */
    private function notifyAccountPasswordUsers(string $actor, bool $protocol, bool $twoFactor): void
    {
        $policy = new SecurityPolicy($this->admins);
        $impact = $this->impact($policy->twoFactor(), $policy->protocol());
        $accountPassword = array_column($impact['davAccountPassword'], 'username');
        $now = Carbon::now();

        /** @var array<string, Carbon> $deadlines */
        $deadlines = [];
        if ($protocol) {
            foreach ($accountPassword as $username) {
                $deadlines[$username] = $policy->protocolDeadline() ?? $now;
            }
        }
        if ($twoFactor) {
            foreach (array_intersect($accountPassword, array_column($impact['twoFactorPending'], 'username')) as $username) {
                $own = $policy->twoFactorDeadlineFor($username) ?? $now;
                $deadlines[$username] = isset($deadlines[$username]) && $deadlines[$username]->lessThan($own) ? $deadlines[$username] : $own;
            }
        }

        $groups = [];
        foreach ($deadlines as $username => $deadline) {
            $when = $deadline->lessThanOrEqualTo($now) ? 'now' : $deadline->copy()->utc()->format('Y-m-d');
            $groups[$when][] = $username;
        }
        foreach ($groups as $when => $recipients) {
            $this->events->fireMutation(
                actor: $actor,
                domain: self::NOTICE_DOMAIN,
                action: self::NOTICE_ACTION,
                target: 'security-policy',
                data: AppPasswordNeededNotify::eventData((string) $when) + [
                    'recipients' => $recipients,
                    'navigate' => '/settings/security',
                    'tag' => 'security.app_password_needed',
                    // One row per policy change and deadline, so a later change notifies again.
                    'dedupe_key' => 'security.app_password_needed:'.$now->getTimestamp().':'.$when,
                ],
            );
        }
    }

    private function hasTwoFactor(string $username): bool
    {
        return UserMfa::query()->where('username', strtolower(trim($username)))->whereNotNull('enabled_at')->exists();
    }

    /**
     * @return list<array{actor: string, setting: string, oldValue: string|null, newValue: string, at: string}>
     */
    private function changes(): array
    {
        return array_values(SecurityPolicyChange::query()
            ->orderByDesc('id')
            ->limit(self::CHANGES_SHOWN)
            ->get()
            ->map(static fn (SecurityPolicyChange $row): array => [
                'actor' => $row->actor,
                'setting' => $row->setting,
                'oldValue' => $row->old_value,
                'newValue' => $row->new_value,
                'at' => $row->created_at->copy()->utc()->toIso8601String(),
            ])
            ->all());
    }

    /**
     * @param  array<int, User>  $users
     * @return list<array{username: string, displayName: string, skips: int, lastSkippedAt: string|null}>
     */
    private function people(array $users): array
    {
        $out = [];
        foreach ($users as $user) {
            $username = (string) $user->username;
            $principal = Principal::forUsername($username);
            $skippedAt = $user->getAttribute('mfa_setup_skipped_at');
            $out[] = [
                'username' => $username,
                'displayName' => trim((string) ($principal->displayname ?? '')) ?: $username,
                'skips' => (int) ($user->getAttribute('mfa_setup_skips') ?? 0),
                'lastSkippedAt' => $skippedAt === null ? null : Carbon::parse((string) $skippedAt)->utc()->toIso8601String(),
            ];
        }

        return $out;
    }

    private static function iso(?Carbon $at): ?string
    {
        return $at?->copy()->utc()->toIso8601String();
    }
}
