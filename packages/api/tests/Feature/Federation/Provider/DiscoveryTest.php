<?php

declare(strict_types=1);

namespace Tests\Feature\Federation\Provider;

use App\Services\Federation\Provider\ProviderSettings;

final class DiscoveryTest extends ProviderTestCase
{
    public function test_discovery_is_json_not_the_app_shell_and_advertises_exactly_what_is_supported(): void
    {
        $this->enableProvider();

        $response = $this->getJson('/.well-known/openid-configuration')->assertOk();
        $this->assertStringContainsString('application/json', (string) $response->headers->get('Content-Type'));
        $doc = $response->json();
        $issuer = app(ProviderSettings::class)->issuer();

        $this->assertSame($issuer, $doc['issuer']);
        $this->assertSame($issuer.'/oidc/authorize', $doc['authorization_endpoint']);
        $this->assertSame($issuer.'/oidc/token', $doc['token_endpoint']);
        $this->assertSame($issuer.'/oidc/logout', $doc['end_session_endpoint']);
        $this->assertSame($issuer.'/api/v1/.well-known/jwks.json', $doc['jwks_uri']);
        $this->assertSame(['code'], $doc['response_types_supported']);
        $this->assertSame(['query'], $doc['response_modes_supported']);
        $this->assertSame(['S256'], $doc['code_challenge_methods_supported']);
        $this->assertSame(['RS256'], $doc['id_token_signing_alg_values_supported']);
        $this->assertSame(['pairwise'], $doc['subject_types_supported']);
        $this->assertSame(['none', 'client_secret_basic', 'client_secret_post'], $doc['token_endpoint_auth_methods_supported']);
        $this->assertSame(['authorization_code', 'refresh_token'], $doc['grant_types_supported']);
        $this->assertFalse($doc['backchannel_logout_supported'], 'Chunk E flips this together with the sender.');
        $this->assertFalse($doc['backchannel_logout_session_supported']);
        $this->assertTrue($doc['authorization_response_iss_parameter_supported']);
        $this->assertFalse($doc['request_parameter_supported']);
        $this->assertArrayNotHasKey('userinfo_endpoint', $doc);
        $this->assertNotContains('email', $doc['claims_supported']);
        $this->assertNotContains('role', $doc['claims_supported']);
    }

    public function test_metadata_clients_are_advertised_only_with_an_allowed_origin(): void
    {
        $this->enableProvider();
        $this->assertArrayNotHasKey('client_id_metadata_document_supported', $this->getJson('/.well-known/openid-configuration')->json());

        $this->settings()->setAllowedOrigins(['https://host.example']);
        $this->assertTrue($this->getJson('/.well-known/openid-configuration')->json('client_id_metadata_document_supported'));
    }

    public function test_discovery_needs_no_session_and_sets_no_cookie(): void
    {
        $this->enableProvider();
        $response = $this->getJson('/.well-known/openid-configuration');
        $this->assertSame([], $response->headers->getCookies());
    }

    public function test_discovery_sends_no_cross_origin_headers(): void
    {
        $this->enableProvider();
        $response = $this->withHeader('Origin', 'https://evil.example')->getJson('/.well-known/openid-configuration');
        $this->assertNull($response->headers->get('Access-Control-Allow-Origin'));
    }
}
