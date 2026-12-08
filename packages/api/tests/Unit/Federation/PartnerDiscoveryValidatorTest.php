<?php

declare(strict_types=1);

namespace Tests\Unit\Federation;

use App\Services\Federation\Host\PartnerDiscoveryException;
use App\Services\Federation\Host\PartnerDiscoveryValidator;
use PHPUnit\Framework\TestCase;
use Tests\Support\FakePartnerDiscovery;

/**
 * T1: a hostile or forged discovery document is refused before anything is stored.
 */
final class PartnerDiscoveryValidatorTest extends TestCase
{
    private const ADDRESS = 'https://home.example';

    public function test_a_good_document_keeps_only_the_small_subset(): void
    {
        $doc = FakePartnerDiscovery::documentFor(self::ADDRESS, [
            'end_session_endpoint' => self::ADDRESS.'/oidc/logout',
            'userinfo_endpoint' => self::ADDRESS.'/userinfo',
            'something_else' => ['x'],
            'token_endpoint_auth_methods_supported' => ['none', 'client_secret_basic'],
        ]);

        $kept = (new PartnerDiscoveryValidator)->validate(self::ADDRESS, $doc);

        $this->assertSame(self::ADDRESS, $kept['issuer']);
        $this->assertSame(self::ADDRESS.'/oidc/token', $kept['token_endpoint']);
        $this->assertSame(self::ADDRESS.'/oidc/logout', $kept['end_session_endpoint']);
        $this->assertTrue($kept['backchannel_logout_supported']);
        $this->assertFalse($kept['authorization_response_iss_parameter_supported']);
        $this->assertSame(['none', 'client_secret_basic'], $kept['token_endpoint_auth_methods_supported']);
        $this->assertArrayNotHasKey('something_else', $kept);
        $this->assertArrayNotHasKey('userinfo_endpoint', $kept);
    }

    public function test_issuer_mismatch_and_foreign_endpoint_refused(): void
    {
        $hostile = [
            'issuer on another origin' => ['issuer' => 'https://home.example.evil.example'],
            'issuer with another port' => ['issuer' => 'https://home.example:8443'],
            'issuer plain http' => ['issuer' => 'http://home.example'],
            'issuer with user info' => ['issuer' => 'https://user@home.example'],
            'issuer with a query' => ['issuer' => 'https://home.example/?a=1'],
            'issuer an array' => ['issuer' => ['https://home.example']],
            'authorization endpoint elsewhere' => ['authorization_endpoint' => 'https://evil.example/authorize'],
            'authorization endpoint on a sibling subdomain' => ['authorization_endpoint' => 'https://sso.home.example/authorize'],
            'token endpoint elsewhere' => ['token_endpoint' => 'https://evil.example/token'],
            'token endpoint relative' => ['token_endpoint' => '/token'],
            'token endpoint javascript' => ['token_endpoint' => 'javascript:alert(1)'],
            'token endpoint with user info' => ['token_endpoint' => 'https://home.example@evil.example/token'],
            'keys elsewhere' => ['jwks_uri' => 'https://evil.example/keys'],
            'keys missing' => ['jwks_uri' => null],
            'huge field' => ['token_endpoint' => 'https://home.example/'.str_repeat('a', 3000)],
            'code flow not offered' => ['response_types_supported' => ['id_token token']],
            'PKCE S256 not offered' => ['code_challenge_methods_supported' => ['plain']],
            'only unusable algorithms' => ['id_token_signing_alg_values_supported' => ['HS256', 'none']],
        ];

        foreach ($hostile as $label => $override) {
            try {
                (new PartnerDiscoveryValidator)->validate(self::ADDRESS, FakePartnerDiscovery::documentFor(self::ADDRESS, $override));
                $this->fail('Expected a refusal: '.$label);
            } catch (PartnerDiscoveryException $e) {
                $this->assertSame(PartnerDiscoveryException::INVALID, $e->reason, $label);
            }
        }
    }

    public function test_a_foreign_end_session_endpoint_is_dropped_not_trusted(): void
    {
        $doc = FakePartnerDiscovery::documentFor(self::ADDRESS, ['end_session_endpoint' => 'https://evil.example/logout']);

        $this->assertNull((new PartnerDiscoveryValidator)->validate(self::ADDRESS, $doc)['end_session_endpoint']);
    }

    public function test_the_issuer_must_be_on_the_address_that_was_typed(): void
    {
        $this->expectException(PartnerDiscoveryException::class);
        (new PartnerDiscoveryValidator)->validate('https://typed.example', FakePartnerDiscovery::documentFor(self::ADDRESS));
    }
}
