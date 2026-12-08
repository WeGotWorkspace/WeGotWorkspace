<?php

declare(strict_types=1);

namespace App\Services\Oidc;

use App\Support\HttpsDetection;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Cookie;

/**
 * Binds a flow to the browser that started it. HttpOnly, `SameSite=Lax` (the
 * callback is a top-level navigation coming back from the provider) and
 * scoped to the callback path only. A callback without this cookie, or with
 * another browser's, finds no flow.
 */
final class OidcFlowCookie
{
    public const NAME = 'wgw_oidc_flow';

    public function issue(string $flowId): Cookie
    {
        return $this->build($flowId, time() + OidcFlowStore::LIFETIME_SECONDS);
    }

    public function forget(): Cookie
    {
        return $this->build('', 1);
    }

    public function read(Request $request): ?string
    {
        $value = $request->cookie(self::NAME);

        return is_string($value) && $value !== '' ? $value : null;
    }

    private function build(string $value, int $expiresAt): Cookie
    {
        return Cookie::create(
            self::NAME,
            $value,
            $expiresAt,
            OidcRelyingParty::callbackPath(),
            null,
            HttpsDetection::isSecure(),
            true,
            false,
            Cookie::SAMESITE_LAX,
        );
    }
}
