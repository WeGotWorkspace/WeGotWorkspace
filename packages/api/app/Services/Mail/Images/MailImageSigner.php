<?php

declare(strict_types=1);

namespace App\Services\Mail\Images;

/**
 * Signs a remote image URL for one user (#401). The server signs only the URLs it found in a
 * message that user can read ({@see MailRemoteImageUrls}), so the proxy fetches nothing else:
 * it is not an open proxy, not even for a signed-in user. The signature does not expire, so the
 * proxy URL stays the same and the browser can cache it.
 */
final class MailImageSigner
{
    public function sign(string $username, string $url): string
    {
        $mac = hash_hmac('sha256', $username."\n".$url, $this->key(), true);

        return rtrim(strtr(base64_encode(substr($mac, 0, 18)), '+/', '-_'), '=');
    }

    public function valid(string $username, string $url, string $signature): bool
    {
        return $signature !== '' && hash_equals($this->sign($username, $url), $signature);
    }

    private function key(): string
    {
        return hash_hmac('sha256', 'wgw-mail-image-proxy', (string) config('app.key'), true);
    }
}
