<?php

declare(strict_types=1);

namespace App\Services\Auth;

use App\Exceptions\ApiHttpException;
use App\Models\AppSetting;
use App\Models\AuthChallenge;
use App\Models\User;
use App\Services\Auth\Mfa\MfaSignIn;
use App\Services\Auth\Policy\SecurityPolicy;
use App\Services\Native\NativeDeviceSessions;

final class AuthTokenService
{
    public function __construct(
        private JwtConfigService $jwtConfig,
        private JwtTokenService $jwtTokens,
        private RefreshTokenRepository $refreshTokens,
        private RevokedTokenRepository $revokedTokens,
        private LoginRateLimiter $rateLimiter,
        private SabreCredentialValidator $credentials,
        private AdminRoleResolver $adminRoles,
        private UserEnabledGuard $enabled,
        private MfaSignIn $mfa,
        private LoginIdentifierResolver $identifiers,
        private NativeDeviceSessions $devices,
    ) {}

    /**
     * Tokens for a user without two-factor; for a user with it on, the
     * `mfa_required` challenge and no tokens; for a user the admin policy asks
     * to set it up (#3049), the `mfa_setup_required` challenge and no tokens.
     *
     * @return array{
     *   access_token: string,
     *   refresh_token: string,
     *   token_type: string,
     *   expires_in: int,
     *   refresh_expires_in: int,
     *   role: 'guest'|'user'|'admin',
     *   username: string
     * }|array{status: 'mfa_required', challenge: string, client: string}|array{status: 'mfa_setup_required', challenge: string, client: string, secret: string, otpauthUri: string, otpauth_uri: string, skippable: bool, deadline: string|null}
     */
    public function issueFromCredentials(string $identifier, string $password, string $ip, string $host = ''): array
    {
        $typed = strtolower(trim($identifier));
        if ($typed === '' || $password === '') {
            throw new ApiHttpException(400, 'Username and password are required.', 'bad_request');
        }
        // Username or email (#2508): resolved before the limiter, which keys on the username.
        $resolved = $this->identifiers->resolveUsername($typed);
        $limitName = $this->rateLimiter->keyName($resolved, $typed);
        if (! $this->rateLimiter->allow($limitName, $ip)) {
            throw new ApiHttpException(429, 'Too many login attempts. Please try again later.', 'throttled');
        }
        if ($this->jwtConfig->signingConfig() === null) {
            throw new ApiHttpException(
                503,
                'JWT key configuration missing. Configure WGW_API_JWT_PRIVATE_KEY(_PATH) and WGW_API_JWT_PUBLIC_KEY(_PATH).',
                'config_error'
            );
        }

        // Read before the password check: a sign-out everywhere that lands while
        // this sign-in runs makes tokenResponse() refuse the pair it would return.
        $epoch = $resolved === null ? null : $this->currentEpoch($resolved);
        $realm = (string) AppSetting::getValue('auth_realm', (string) config('wgw.auth_realm'));
        if ($resolved === null || ! $this->credentials->validate($resolved, $password, $realm)) {
            $this->rateLimiter->hit($limitName, $ip);
            throw new ApiHttpException(401, 'Invalid credentials.', 'unauthorized');
        }
        $username = $resolved;

        $this->rateLimiter->reset($username, $ip);

        $challenge = $this->mfa->challengeAfterPassword($username, AuthChallenge::CLIENT_SPA, $host);
        if ($challenge !== null) {
            return $challenge;
        }
        $this->rateLimiter->rememberAddress($username, $ip);

        return $this->issueForUsername($username, $epoch);
    }

    /**
     * @return array{
     *   access_token: string,
     *   refresh_token: string,
     *   token_type: string,
     *   expires_in: int,
     *   refresh_expires_in: int,
     *   role: 'guest'|'user'|'admin',
     *   username: string
     * }
     */
    public function refresh(string $refreshToken): array
    {
        if ($refreshToken === '') {
            throw new ApiHttpException(400, 'refresh_token is required.', 'bad_request');
        }
        if ($this->jwtConfig->signingConfig() === null) {
            throw new ApiHttpException(503, 'JWT key configuration missing.', 'config_error');
        }

        $this->refuseDeviceToken($refreshToken);

        // The successor keeps the epoch its parent was minted under (see tokenResponse).
        $rotated = $this->refreshTokens->consume(
            $refreshToken,
            fn (string $username, string $familyId, int $epoch): string => $this->issueRefreshToken($username, $familyId, $epoch),
        );
        if ($rotated === null) {
            throw new ApiHttpException(401, 'Invalid refresh token.', 'unauthorized');
        }

        $username = $rotated['username'];
        $this->requireEnabled($username);
        if ($this->mustSetUpTwoFactor($username)) {
            // End this session: the next sign-in asks for the setup the policy requires.
            $this->refreshTokens->revoke($rotated['refresh_token']);
            $this->refuseUntilTwoFactor();
        }

        return $this->tokenResponse($username, $this->roleFor($username), $rotated['refresh_token']);
    }

    /**
     * New sign-in session for an installed web app, forked from the session
     * whose refresh token its cookie jar copied (RefreshTokenRepository::forkable).
     *
     * @return array{
     *   access_token: string,
     *   refresh_token: string,
     *   token_type: string,
     *   expires_in: int,
     *   refresh_expires_in: int,
     *   role: 'guest'|'user'|'admin',
     *   username: string
     * }
     */
    public function fork(string $refreshToken): array
    {
        if ($refreshToken === '') {
            throw new ApiHttpException(400, 'refresh_token is required.', 'bad_request');
        }
        if ($this->jwtConfig->signingConfig() === null) {
            throw new ApiHttpException(503, 'JWT key configuration missing.', 'config_error');
        }

        $this->refuseDeviceToken($refreshToken);

        $parent = $this->refreshTokens->forkable($refreshToken);
        if ($parent === null) {
            throw new ApiHttpException(401, 'Invalid refresh token.', 'unauthorized');
        }
        $username = $parent['username'];
        $this->requireEnabled($username);
        if ($this->mustSetUpTwoFactor($username)) {
            $this->refuseUntilTwoFactor();
        }
        $role = $this->roleFor($username);
        $forked = $this->refreshTokens->issueForked($username, $role, $parent['family_id'], $parent['epoch']);

        return $this->tokenResponse($username, $role, $forked);
    }

    /**
     * The first tokens of a native device. $deviceId names their refresh family. A device
     * never gets the admin role: it holds its tokens for weeks and has no admin screens.
     *
     * @return array{
     *   access_token: string,
     *   refresh_token: string,
     *   token_type: string,
     *   expires_in: int,
     *   refresh_expires_in: int,
     *   role: 'guest'|'user'|'admin',
     *   username: string
     * }
     */
    public function issueForDevice(string $username, string $deviceId, int $epoch): array
    {
        $this->requireSigningKey();
        $this->requireEnabled($username);

        return $this->tokenResponse($username, 'user', $this->refreshTokens->issue($username, 'user', $deviceId, $epoch), true);
    }

    /**
     * The caller checked that a device holds this token.
     *
     * @return array{
     *   access_token: string,
     *   refresh_token: string,
     *   token_type: string,
     *   expires_in: int,
     *   refresh_expires_in: int,
     *   role: 'guest'|'user'|'admin',
     *   username: string
     * }
     */
    public function refreshForDevice(string $refreshToken): array
    {
        $this->requireSigningKey();
        $rotated = $this->refreshTokens->consume($refreshToken, function (string $username, string $familyId, int $epoch): string {
            $this->requireEnabled($username);

            return $this->refreshTokens->issueRotated($username, 'user', $familyId, $epoch);
        });
        if ($rotated === null) {
            throw new ApiHttpException(401, 'Invalid refresh token.', 'unauthorized');
        }
        $this->requireEnabled($rotated['username']);

        return $this->tokenResponse($rotated['username'], 'user', $rotated['refresh_token'], true);
    }

    /**
     * @param  array{username: string, role: 'guest'|'user'|'admin', sid?: string}  $principal
     */
    public function revoke(?array $principal, ?string $bearerToken, ?string $refreshToken): void
    {
        if ($principal !== null && $bearerToken !== null) {
            $this->revokeAccessToken($bearerToken, $principal);
        }
        // The access token names its session: end it even when the refresh
        // cookie is not sent, so the session's download tickets end too.
        $sid = $principal['sid'] ?? null;
        if ($principal !== null && is_string($sid) && $sid !== '') {
            $this->refreshTokens->revokeFamilyOf($principal['username'], $sid);
        }
        if ($refreshToken !== null && $refreshToken !== '') {
            $this->refreshTokens->revoke($refreshToken);
        }
    }

    /**
     * @return array{
     *   access_token: string,
     *   refresh_token: string,
     *   token_type: string,
     *   expires_in: int,
     *   refresh_expires_in: int,
     *   role: 'guest'|'user'|'admin',
     *   username: string
     * }
     */
    public function issueForUsername(string $username, ?int $epoch = null): array
    {
        $username = strtolower(trim($username));
        if ($username === '') {
            throw new ApiHttpException(400, 'Username is required.', 'bad_request');
        }
        if ($this->jwtConfig->signingConfig() === null) {
            throw new ApiHttpException(503, 'JWT key configuration missing.', 'config_error');
        }
        if (! $this->enabled->isEnabled($username)) {
            throw new ApiHttpException(401, 'Invalid credentials.', 'unauthorized');
        }

        return $this->issueTokenPair($username, $this->roleFor($username), $epoch);
    }

    /**
     * users.access_token_epoch, or null when there is no such user.
     */
    private function currentEpoch(string $username): ?int
    {
        $epoch = User::query()->where('username', $username)->value('access_token_epoch');

        return $epoch === null ? null : (int) $epoch;
    }

    private function issueRefreshToken(string $username, string $familyId, int $epoch): string
    {
        $this->requireEnabled($username);

        return $this->refreshTokens->issueRotated($username, $this->roleFor($username), $familyId, $epoch);
    }

    private function requireSigningKey(): void
    {
        if ($this->jwtConfig->signingConfig() === null) {
            throw new ApiHttpException(503, 'JWT key configuration missing.', 'config_error');
        }
    }

    /** The refresh cookie carries browser sessions only. A device token in it is refused and stays as it was. */
    private function refuseDeviceToken(string $refreshToken): void
    {
        if ($this->devices->deviceOf($refreshToken) !== null) {
            throw new ApiHttpException(401, 'Invalid refresh token.', 'unauthorized');
        }
    }

    /** Past the two-factor policy's deadline without it on (#3049): no more refreshes. */
    private function mustSetUpTwoFactor(string $username): bool
    {
        return app(SecurityPolicy::class)->requiresSetupNow($username);
    }

    private function refuseUntilTwoFactor(): never
    {
        throw new ApiHttpException(401, 'Sign in again to set up two-factor sign-in.', 'mfa_setup_required');
    }

    private function requireEnabled(string $username): void
    {
        $user = User::query()->where('username', $username)->first();
        if ($user === null || ! $user->isEnabled()) {
            throw new ApiHttpException(401, 'Invalid credentials.', 'unauthorized');
        }
    }

    /**
     * @return 'admin'|'user'
     */
    private function roleFor(string $username): string
    {
        return $this->adminRoles->isAdmin($username) ? 'admin' : 'user';
    }

    /**
     * @param  array{username: string, role: 'guest'|'user'|'admin'}  $principal
     */
    private function revokeAccessToken(string $token, array $principal): void
    {
        $kid = $this->jwtConfig->readKid($token);
        if ($kid === null) {
            return;
        }
        $claims = $this->jwtTokens->validate($token, $kid);
        if ($claims === null || $claims['sub'] !== $principal['username']) {
            return;
        }
        $this->revokedTokens->revoke($claims['jti'], $claims['exp']);
    }

    /**
     * @param  'guest'|'user'|'admin'  $role
     * @return array{
     *   access_token: string,
     *   refresh_token: string,
     *   token_type: string,
     *   expires_in: int,
     *   refresh_expires_in: int,
     *   role: 'guest'|'user'|'admin',
     *   username: string
     * }
     */
    private function issueTokenPair(string $username, string $role, ?int $epoch): array
    {
        return $this->tokenResponse($username, $role, $this->refreshTokens->issue($username, $role, null, $epoch));
    }

    /**
     * @param  'guest'|'user'|'admin'  $role
     * @return array{
     *   access_token: string,
     *   refresh_token: string,
     *   token_type: string,
     *   expires_in: int,
     *   refresh_expires_in: int,
     *   role: 'guest'|'user'|'admin',
     *   username: string
     * }
     */
    private function tokenResponse(string $username, string $role, string $refreshToken, bool $device = false): array
    {
        $ttl = $this->jwtConfig->accessTtl();
        $uid = 0;
        $epoch = null;
        if ($role !== 'guest') {
            $user = User::query()->where('username', $username)->first(['id', 'access_token_epoch']);
            $uid = $user === null ? 0 : (int) $user->id;
            $epoch = $user === null ? null : (int) $user->access_token_epoch;
            // The refresh row remembers the epoch it was minted under (sign-in: read before
            // the password check; rotation: the parent's). A user row ahead of it means a
            // sign-out everywhere landed since, also when that revoke has not reached this
            // row yet or this is a grace replay: end the token and refuse.
            $minted = $this->refreshTokens->epochFor($refreshToken);
            if ($epoch !== null && $minted !== null && $epoch > $minted) {
                $this->refreshTokens->revoke($refreshToken);
                throw new ApiHttpException(401, 'Invalid credentials.', 'unauthorized');
            }
        }
        $claims = [
            'sub' => $username,
            'role' => $role,
            'exp' => time() + $ttl,
            'uid' => $uid,
        ];
        // A sign-out everywhere bumps access_token_epoch; bearer auth then refuses this token.
        if ($epoch !== null) {
            $claims['ep'] = $epoch;
        }
        $sid = $this->refreshTokens->familyIdFor($refreshToken);
        if ($sid !== null) {
            $claims['sid'] = $sid;
        }
        if ($device) {
            $claims['dev'] = true;
        }
        $access = $this->jwtTokens->issue($claims);

        return [
            'access_token' => $access,
            'refresh_token' => $refreshToken,
            'token_type' => 'Bearer',
            'expires_in' => $ttl,
            'refresh_expires_in' => $this->refreshTokens->refreshTtl(),
            'role' => $role,
            'username' => $username,
        ];
    }
}
