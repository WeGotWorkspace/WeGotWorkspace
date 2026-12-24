<?php

declare(strict_types=1);

namespace App\Services\Auth;

use App\Models\AppPassword;
use App\Models\User;
use App\Services\Auth\Mfa\UserMfaService;
use App\Services\Auth\Policy\SecurityPolicy;
use Closure;
use Illuminate\Support\Carbon;

/**
 * The password check shared by DAV Basic and Meet Basic (#2271): an app
 * password first, then the account password. Each caller keeps its own
 * account-password check (DAV with the APCu verified-password memory), passed
 * in as a closure, and its own rate limiting.
 *
 * An app password never reaches the account-password check and is never
 * remembered. A sign-in with the account password is recorded in
 * `users.dav_password_used_at`, at most once per five minutes, so the user can
 * see which clients still need an app password.
 *
 * With two-factor on (#2273) the account password is refused before the
 * caller's check runs, so a password remembered in APCu from before cannot
 * sign in either. Only app passwords work then.
 *
 * The admin security policy (#3049) comes first: `off` refuses every Basic
 * sign-in, app passwords included; `app_passwords_only` after its deadline,
 * or a two-factor policy that covers the user after its deadline, refuses the
 * account password the same way two-factor does, before the caller's check.
 */
final class ProtocolCredentials
{
    public const int ACCOUNT_PASSWORD_TOUCH_SECONDS = 300;

    public const string DAV = 'dav';

    public const string MEET = 'meet';

    public function __construct(
        private AppPasswordService $appPasswords,
        private UserEnabledGuard $enabled,
        private UserMfaService $mfa,
    ) {}

    /**
     * @param  Closure(): bool  $accountPasswordMatches
     */
    public function verify(
        string $username,
        string $password,
        ?string $client,
        Closure $accountPasswordMatches,
        string $audience = self::DAV,
        ?AppPasswordScope &$scope = null,
    ): bool {
        $username = strtolower(trim($username));
        $scope = null;
        if ($username === '' || $password === '') {
            return false;
        }
        $policy = app(SecurityPolicy::class);
        if ($policy->protocolOff()) {
            return false;
        }

        $appPassword = $this->appPasswords->match($username, $password, $client);
        if ($appPassword !== null) {
            return $this->acceptAppPassword($appPassword, $username, $audience, $scope);
        }

        if ($this->mfa->isEnabled($username) || $policy->refusesAccountPassword($username)) {
            return false;
        }
        if (! $accountPasswordMatches() || ! $this->enabled->isEnabled($username)) {
            return false;
        }

        $this->touchAccountPasswordUse($username);
        $scope = AppPasswordScope::all();

        return true;
    }

    /**
     * The app-password half of verify(), for a caller whose protocol sign-in
     * limit is reached: a valid app password still signs in, the account
     * password is not checked at all (#2273). App passwords are ~75 random
     * bits behind one indexed sha256 lookup, so this gives no guessing gain,
     * and an old client still sending the account password after two-factor
     * was turned on cannot lock out the user's new app passwords.
     */
    public function verifyAppPasswordOnly(
        string $username,
        string $password,
        ?string $client,
        string $audience = self::DAV,
        ?AppPasswordScope &$scope = null,
    ): bool {
        $username = strtolower(trim($username));
        $scope = null;
        if ($username === '' || $password === '' || app(SecurityPolicy::class)->protocolOff()) {
            return false;
        }

        $appPassword = $this->appPasswords->match($username, $password, $client);

        return $appPassword !== null && $this->acceptAppPassword($appPassword, $username, $audience, $scope);
    }

    /**
     * An app password signs in only where its service allows (#2511): Meet Basic
     * takes only a password with no limit on apps or owner, DAV one with at least one app. The scope goes out to
     * the caller; a refused password is refused, it never falls back to the
     * account-password check.
     */
    private function acceptAppPassword(AppPassword $appPassword, string $username, string $audience, ?AppPasswordScope &$scope): bool
    {
        $found = $appPassword->scope();
        $allowed = $audience === self::MEET ? $found->allowsMeet() : $found->allowsDav();
        if (! $allowed || ! $this->enabled->isEnabled($username)) {
            return false;
        }
        $scope = $found;

        return true;
    }

    private function touchAccountPasswordUse(string $username): void
    {
        $now = Carbon::now();
        User::query()
            ->where('username', $username)
            ->where(static function ($query) use ($now): void {
                $query->whereNull('dav_password_used_at')
                    ->orWhere('dav_password_used_at', '<=', $now->copy()->subSeconds(self::ACCOUNT_PASSWORD_TOUCH_SECONDS));
            })
            ->update(['dav_password_used_at' => $now]);
    }
}
