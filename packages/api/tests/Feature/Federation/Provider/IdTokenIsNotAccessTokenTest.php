<?php

declare(strict_types=1);

namespace Tests\Feature\Federation\Provider;

use App\Services\Auth\BearerAuthenticationService;
use App\Services\Auth\JwtConfigService;
use App\Services\Auth\JwtTokenService;
use App\Services\Jmap\JmapCapabilities;

/**
 * T18: id-tokens and API access tokens share signing keys only.
 */
final class IdTokenIsNotAccessTokenTest extends ProviderTestCase
{
    public function test_an_id_token_is_refused_as_an_api_access_token(): void
    {
        $this->enableProvider();
        $clientId = $this->manualClient()['client_id'];
        $pkce = $this->pkce();
        $code = $this->obtainCode($clientId, $pkce['challenge'], 'openid');
        $idToken = (string) $this->postJson('/oidc/token', $this->tokenForm($clientId, $code, $pkce['verifier']))->assertOk()->json('id_token');

        $kid = app(JwtConfigService::class)->readKid($idToken);
        $this->assertNotNull($kid);
        // Signed by the API's own key and still not a valid access token.
        $this->assertNull(app(JwtTokenService::class)->validate($idToken, $kid));
        $this->withBearer($idToken)->getJson('/api/v1/me')->assertStatus(401);
        $this->withBearer($idToken)->postJson('/api/v1/jmap', ['using' => [JmapCapabilities::CORE, JmapCapabilities::ADMIN], 'methodCalls' => []])->assertStatus(401);
        $this->assertTrue(class_exists(BearerAuthenticationService::class));
    }

    public function test_the_issuer_is_the_workspace_origin_not_the_api_issuer(): void
    {
        $this->assertNotSame((string) config('wgw.jwt.issuer'), $this->settings()->issuer());
        $this->assertMatchesRegularExpression('#^https?://[^/]+$#', $this->settings()->issuer());
    }
}
