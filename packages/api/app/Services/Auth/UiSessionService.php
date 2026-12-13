<?php

declare(strict_types=1);

namespace App\Services\Auth;

use App\Dav\Auth\UiAuthSecret;
use App\Models\User;
use App\Services\Installer\InstallerWebBase;
use App\Support\HttpsDetection;
use App\Support\WgwInstallConfig;
use Symfony\Component\HttpFoundation\Cookie;

/**
 * Signed HttpOnly browser session cookie for drive HTML.
 */
final class UiSessionService
{
    private const COOKIE = 'sabre_ui_auth';

    private const COOKIE_VERSION = 3;

    public function __construct(
        private WgwInstallConfig $install,
        private RefreshTokenRepository $refreshTokens,
    ) {}

    public function establish(string $username, string $realm, string $webBase): Cookie
    {
        $this->ensureSecretFile();

        $normalized = strtolower(trim($username));
        if ($normalized === '') {
            throw new \InvalidArgumentException('Username is required.');
        }

        return $this->buildCookie($normalized, $realm, $this->cookiePath($webBase));
    }

    private function ensureSecretFile(): void
    {
        UiAuthSecret::ensure($this->install);
    }

    /**
     * @param  non-empty-string  $username
     */
    public function buildCookie(string $username, string $realm, string $path): Cookie
    {
        $secret = UiAuthSecret::read();
        if ($secret === null) {
            throw new \RuntimeException('UI auth secret is not available.');
        }

        $ttl = $this->refreshTokens->refreshTtl();
        $exp = time() + $ttl;
        $user = User::query()->where('username', strtolower(trim($username)))->first(['id', 'ui_session_epoch', 'origin']);
        if ($user === null) {
            throw new \RuntimeException('User does not exist.');
        }
        // The cookie opens DAV; an invited guest (Epic #2840) never gets one.
        if ($user->isGuest()) {
            throw new \RuntimeException('Invited guests have no browser DAV session.');
        }
        $payload = json_encode([
            'v' => self::COOKIE_VERSION,
            'u' => $username,
            'r' => $realm,
            'e' => $exp,
            'exp' => $exp,
            'ep' => (int) $user->ui_session_epoch,
            'uid' => (int) $user->id,
        ], JSON_THROW_ON_ERROR);

        $b64Payload = $this->base64UrlEncode($payload);
        $sig = hash_hmac('sha256', $b64Payload, $secret, true);
        $value = $b64Payload.'.'.$this->base64UrlEncode($sig);

        $secure = HttpsDetection::isSecure();

        return Cookie::create(
            self::COOKIE,
            $value,
            time() + $ttl,
            $path === '' ? '/' : $path,
            null,
            $secure,
            true,
            false,
            Cookie::SAMESITE_LAX,
        );
    }

    public function issuedCookiePath(string $webBase): string
    {
        return $this->cookiePath($webBase);
    }

    private function cookiePath(string $webBase): string
    {
        $path = rtrim(InstallerWebBase::url($webBase, '/'), '/');

        return $path === '' ? '/' : $path;
    }

    private function base64UrlEncode(string $data): string
    {
        return rtrim(strtr(base64_encode($data), '+/', '-_'), '=');
    }
}
