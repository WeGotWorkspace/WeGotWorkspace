<?php

declare(strict_types=1);

namespace App\Services\Auth\Mfa;

use App\Exceptions\ApiHttpException;
use App\Models\AuthChallenge;
use App\Models\User;
use App\Services\Auth\LoginRateLimiter;
use App\Services\Auth\Policy\SecurityPolicy;
use App\Services\Auth\UserEnabledGuard;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * The step after a correct password for a user with two-factor on (#2273),
 * shared by `auth/mfa-challenges/…` (client `spa`) and `oauth/session`
 * (client `oauth`). It answers who signed in; the caller issues tokens or
 * starts the web session.
 *
 * Order on every code: the address limit, the challenge lookup (an unknown id
 * counts on the address only), the user-and-address limit, the enabled check,
 * the per-user code lock, a spent code (refused, not counted), then the
 * attempt on the challenge and the code.
 *
 * A user the admin two-factor policy covers (#3049) and who has it off gets a
 * `setup` challenge instead, with a new secret: confirming a code turns
 * two-factor on before they sign in; before the policy's deadline they may
 * skip, which is counted on their user row.
 */
final class MfaSignIn
{
    public function __construct(
        private UserMfaService $mfa,
        private AuthChallengeService $challenges,
        private MfaCodeCheck $codes,
        private TotpService $totp,
        private LoginRateLimiter $limiter,
        private UserEnabledGuard $enabled,
    ) {}

    /**
     * The `mfa_required` answer for a user with two-factor on, the
     * `mfa_setup_required` answer for a user the policy covers without it, or
     * null.
     *
     * @return array{status: 'mfa_required', challenge: string, client: string}|array{status: 'mfa_setup_required', challenge: string, client: string, secret: string, otpauthUri: string, otpauth_uri: string, skippable: bool, deadline: string|null}|null
     */
    public function challengeAfterPassword(string $username, string $client, string $host = ''): ?array
    {
        if ($this->mfa->isEnabled($username)) {
            return [
                'status' => 'mfa_required',
                'challenge' => $this->challenges->issue($username, AuthChallenge::KIND_LOGIN, $client),
                'client' => $client,
            ];
        }
        $policy = app(SecurityPolicy::class);
        if (! $policy->coversTwoFactor($username)) {
            return null;
        }
        $secret = $this->totp->generateSecret();

        return [
            'status' => 'mfa_setup_required',
            'challenge' => $this->challenges->issue($username, AuthChallenge::KIND_SETUP, $client, $secret),
            'client' => $client,
            'secret' => $secret,
            'otpauthUri' => $uri = $this->totp->provisioningUri($host, $username, $secret),
            // Old name, kept one release (#3139); #3146 removes it.
            'otpauth_uri' => $uri,
            'skippable' => ! $policy->twoFactorGraceOver($username),
            'deadline' => $policy->twoFactorDeadlineFor($username)?->copy()->utc()->toIso8601String(),
        ];
    }

    /**
     * A code or a recovery code on a `login` challenge.
     *
     * @return array{status: 'ok', username: string, epoch: int|null}|array{status: 'mfa_replace_required', challenge: string, client: string, secret: string, otpauthUri: string, otpauth_uri: string}
     */
    public function verify(string $id, string $client, ?string $code, ?string $recoveryCode, string $ip, string $host): array
    {
        $code = $this->blankToNull($code);
        $recoveryCode = $this->blankToNull($recoveryCode);
        if (($code === null) === ($recoveryCode === null)) {
            throw new ApiHttpException(400, 'Send an authenticator code or a recovery code.', 'bad_request');
        }

        $challenge = $this->open($id, $client, AuthChallenge::KIND_LOGIN, $ip);
        $username = $challenge->username;
        if ($code !== null && $this->codes->isSpentTotp($username, $code)) {
            throw self::wrongCode();
        }
        $this->reserve($challenge);
        // Read before the code is checked: a revokeAll() that commits after this makes the
        // caller's refresh row older than the user row, and tokenResponse refuses it.
        $epoch = $this->accessTokenEpoch($username);

        if ($code !== null) {
            if (! $this->codes->acceptTotp($username, $code)) {
                $this->refuse($challenge, $ip);
            }
            $this->challenges->consume($challenge);
            $this->limiter->reset($username, $ip);
            $this->limiter->rememberAddress($username, $ip);

            return ['status' => 'ok', 'username' => $username, 'epoch' => $epoch];
        }

        if (! $this->codes->acceptRecoveryCode($username, (string) $recoveryCode)) {
            $this->refuse($challenge, $ip);
        }
        $this->challenges->consume($challenge);
        $secret = $this->totp->generateSecret();

        return [
            'status' => 'mfa_replace_required',
            'challenge' => $this->challenges->issue($username, AuthChallenge::KIND_REPLACE, $client, $secret),
            'client' => $client,
            'secret' => $secret,
            'otpauthUri' => $uri = $this->totp->provisioningUri($host, $username, $secret),
            // Old name, kept one release (#3139); #3146 removes it.
            'otpauth_uri' => $uri,
        ];
    }

    /**
     * A code from the new secret on a `replace` challenge. Stores it, replaces
     * the recovery codes and ends every session before the caller signs in.
     *
     * @return array{username: string, recovery_codes: list<string>}
     */
    public function replace(string $id, string $client, string $code, string $ip): array
    {
        return $this->confirmNewSecret($id, $client, AuthChallenge::KIND_REPLACE, $code, $ip,
            fn (string $username, string $secret, int $step): array => $this->mfa->replace($username, $secret, $step));
    }

    /**
     * A code from the new secret on a `setup` challenge: turns two-factor on,
     * stores new recovery codes and ends every older session before the caller
     * signs in.
     *
     * @return array{username: string, recovery_codes: list<string>}
     */
    public function setUp(string $id, string $client, string $code, string $ip): array
    {
        return $this->confirmNewSecret($id, $client, AuthChallenge::KIND_SETUP, $code, $ip,
            function (string $username, string $secret, int $step): array {
                $this->mfa->startSetup($username, $secret);

                return $this->mfa->enable($username, $step);
            });
    }

    /**
     * Checks a code against the challenge's pending secret, then stores it
     * with `$store` (which answers the new recovery codes).
     *
     * @param  \Closure(string, string, int): list<string>  $store
     * @return array{username: string, recovery_codes: list<string>}
     */
    private function confirmNewSecret(string $id, string $client, string $kind, string $code, string $ip, \Closure $store): array
    {
        $challenge = $this->open($id, $client, $kind, $ip);
        $this->reserve($challenge);
        $username = $challenge->username;
        $secret = $this->mfa->readPendingSecret($challenge);

        $step = $this->codes->matchNewSecret($username, $secret, $code);
        if ($step === null) {
            $this->refuse($challenge, $ip);
        }
        $this->challenges->consume($challenge);
        $recoveryCodes = $store($username, $secret, $step);
        $this->limiter->reset($username, $ip);
        $this->limiter->rememberAddress($username, $ip);

        return ['username' => $username, 'recovery_codes' => $recoveryCodes];
    }

    /**
     * Signs in without setting up two-factor, only before the policy's
     * deadline. A skip by a user the policy still covers is counted.
     *
     * @return array{username: string, epoch: int|null}
     */
    public function skip(string $id, string $client, string $ip): array
    {
        $challenge = $this->open($id, $client, AuthChallenge::KIND_SETUP, $ip);
        $username = $challenge->username;
        $policy = app(SecurityPolicy::class);
        $covered = $policy->coversTwoFactor($username);
        if ($covered && $policy->twoFactorGraceOver($username)) {
            throw new ApiHttpException(403, 'Set up two-factor sign-in to continue. The time to skip it has ended.', 'mfa_setup_required');
        }
        $epoch = $this->accessTokenEpoch($username);
        $this->challenges->consume($challenge);
        if ($covered) {
            User::query()->where('username', $username)->update([
                'mfa_setup_skips' => DB::raw('mfa_setup_skips + 1'),
                'mfa_setup_skipped_at' => Carbon::now(),
            ]);
        }
        $this->limiter->reset($username, $ip);
        $this->limiter->rememberAddress($username, $ip);

        return ['username' => $username, 'epoch' => $epoch];
    }

    /**
     * The kind of an open challenge of this client, for `oauth/session`, which
     * takes both steps on one route.
     */
    public function kindOf(string $id, string $client): ?string
    {
        return $this->challenges->findOpen($id, $client)?->kind;
    }

    private function open(string $id, string $client, string $kind, string $ip): AuthChallenge
    {
        if (! $this->limiter->allowIp($ip)) {
            throw LoginRateLimiter::throttled($this->limiter->ipRetryAfter($ip));
        }

        $challenge = $this->challenges->findOpen($id, $client);
        if ($challenge === null || $challenge->kind !== $kind) {
            $this->limiter->hitIp($ip);

            throw AuthChallengeService::notFound();
        }

        $username = $challenge->username;
        if (! $this->limiter->allow($username, $ip)) {
            throw LoginRateLimiter::throttled($this->limiter->retryAfter($username, $ip));
        }
        if (! $this->enabled->isEnabled($username)) {
            $this->challenges->consume($challenge);

            throw new ApiHttpException(401, 'Invalid credentials.', 'unauthorized');
        }

        return $challenge;
    }

    /**
     * Counts this try on the challenge, atomically, before the code is read.
     */
    private function reserve(AuthChallenge $challenge): void
    {
        if (! $this->challenges->reserveAttempt($challenge)) {
            throw AuthChallengeService::notFound();
        }
    }

    private static function wrongCode(): ApiHttpException
    {
        return new ApiHttpException(401, 'That code is not right. Check the time on your phone and try again.', 'mfa_code_invalid');
    }

    /**
     * users.access_token_epoch, or null when there is no such user.
     */
    public function accessTokenEpoch(string $username): ?int
    {
        $epoch = User::query()->where('username', $username)->value('access_token_epoch');

        return $epoch === null ? null : (int) $epoch;
    }

    private function refuse(AuthChallenge $challenge, string $ip): never
    {
        $this->limiter->hit($challenge->username, $ip);

        throw self::wrongCode();
    }

    private function blankToNull(?string $value): ?string
    {
        $value = trim((string) $value);

        return $value === '' ? null : $value;
    }
}
