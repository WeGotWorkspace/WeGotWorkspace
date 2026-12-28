<?php

declare(strict_types=1);

namespace App\Services\Auth;

final class BearerAuthenticationService
{
    public function __construct(
        private JwtConfigService $jwtConfig,
        private JwtTokenService $jwtTokens,
        private RevokedTokenRepository $revokedTokens,
        private UserEnabledGuard $enabled,
        private AdminRoleResolver $adminRoles,
        private RefreshTokenRepository $refreshTokens,
    ) {}

    /**
     * `sid` is the refresh-token family (sign-in session) when the token
     * carries one; tokens minted before the claim existed have none.
     *
     * @return array{username: string, role: 'guest'|'user'|'admin', sid?: string}|null
     */
    public function authenticate(?string $authorizationHeader): ?array
    {
        if ($authorizationHeader === null || ! preg_match('/^Bearer\s+(.+)$/i', $authorizationHeader, $matches)) {
            return null;
        }
        $token = trim((string) $matches[1]);
        if ($token === '') {
            return null;
        }
        $kid = $this->jwtConfig->readKid($token);
        if ($kid === null) {
            return null;
        }
        $claims = $this->jwtTokens->validate($token, $kid);
        if ($claims === null) {
            return null;
        }
        if ($this->revokedTokens->isRevoked($claims['jti'])) {
            return null;
        }
        // A native device is signed out at once, not when its access token runs out.
        if (isset($claims['dev']) && ! $this->refreshTokens->isFamilyLive($claims['sub'], $claims['sid'] ?? '')) {
            return null;
        }
        // Guest subjects (share links, Meet peers) have no users row. The guard
        // treats that as disabled; role checks still reject them on user routes.
        if ($claims['role'] !== 'guest') {
            $session = $this->enabled->enabledSession($claims['sub']);
            if ($session === null) {
                return null;
            }
            // Tokens minted before uid existed stay valid until they expire.
            // A present uid that does not match the current users.id is a reused name.
            if (array_key_exists('uid', $claims) && (int) $claims['uid'] !== $session['id']) {
                return null;
            }
            // users.access_token_epoch is bumped only by UserSessionRevoker::revokeAll()
            // (sign-out everywhere), not by signing out one device. A token minted
            // before that is refused at once instead of at exp.
            // Tokens minted before the ep claim existed stay valid until they expire.
            if (array_key_exists('ep', $claims) && $claims['ep'] < $session['access_epoch']) {
                return null;
            }
        }

        $role = $claims['role'];
        // The admin claim is trusted only while the subject is still an administrator.
        // Demotion must take effect before this access token expires.
        if ($role === 'admin' && ! $this->adminRoles->isAdmin($claims['sub'])) {
            $role = 'user';
        }

        $principal = [
            'username' => $claims['sub'],
            'role' => $role,
        ];
        if (isset($claims['sid'])) {
            $principal['sid'] = $claims['sid'];
        }

        return $principal;
    }

    public function extractBearerToken(?string $authorizationHeader): ?string
    {
        if ($authorizationHeader === null || ! preg_match('/^Bearer\s+(.+)$/i', $authorizationHeader, $matches)) {
            return null;
        }
        $token = trim((string) $matches[1]);

        return $token !== '' ? $token : null;
    }
}
