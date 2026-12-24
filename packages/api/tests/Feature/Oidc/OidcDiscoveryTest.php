<?php

declare(strict_types=1);

namespace Tests\Feature\Oidc;

use App\Models\OidcIssuer;
use App\Services\Oidc\OidcDiscovery;
use App\Services\Oidc\OidcException;
use Illuminate\Support\Facades\Http;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\FakesOidcProvider;
use Tests\Support\WgwDatabaseTestCase;

/**
 * T1: a hostile or forged discovery document cannot redirect trust.
 */
final class OidcDiscoveryTest extends WgwDatabaseTestCase
{
    use FakesOidcProvider;

    protected function setUp(): void
    {
        parent::setUp();
        $this->bindDns();
    }

    private function assertRefusedWith(string $reason, string $issuer = ''): void
    {
        try {
            app(OidcDiscovery::class)->refresh($issuer === '' ? $this->oidcIssuer : $issuer);
            $this->fail('Expected '.$reason);
        } catch (OidcException $e) {
            $this->assertSame($reason, $e->reason);
        }
    }

    public function test_a_good_document_is_pinned_cached_and_not_fetched_again(): void
    {
        $this->fakeProvider([$this->rsaKey()]);

        $metadata = app(OidcDiscovery::class)->metadata($this->oidcIssuer);
        $this->assertSame($this->oidcIssuer, $metadata->issuer);
        $this->assertSame($this->oidcIssuer.'/token', $metadata->tokenEndpoint);
        $this->assertTrue($metadata->issParameterSupported);

        app(OidcDiscovery::class)->metadata($this->oidcIssuer);
        $this->assertCount(1, $this->oidcRequestsTo('/.well-known/openid-configuration'));
    }

    public function test_issuer_mismatch_and_foreign_endpoint_refused(): void
    {
        // The document names another issuer (a mix-up or a hostile host).
        $this->fakeProvider([], $this->discoveryDocument(['issuer' => 'https://evil.example.test']));
        $this->assertRefusedWith(OidcException::ISSUER_MISMATCH);
        $this->assertNull(OidcIssuer::query()->firstOrFail()->metadata, 'nothing is cached after a refusal');

        // Same issuer string with one more character is not the same issuer.
        $this->travel(31)->seconds();
        $this->fakeProvider([], $this->discoveryDocument(['issuer' => $this->oidcIssuer.'/']));
        $this->assertRefusedWith(OidcException::ISSUER_MISMATCH);

        foreach ([
            'authorization_endpoint' => 'https://evil.example.test/authorize',
            'token_endpoint' => 'https://home.example.test:8443/token',
            'jwks_uri' => 'http://home.example.test/jwks',
        ] as $key => $value) {
            $this->travel(31)->seconds();
            $this->fakeProvider([], $this->discoveryDocument([$key => $value]));
            $this->assertRefusedWith(OidcException::FOREIGN_ENDPOINT);
        }

        foreach (['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as $key) {
            $this->travel(31)->seconds();
            $this->fakeProvider([], $this->discoveryDocument([$key => null]));
            $this->assertRefusedWith(OidcException::MALFORMED_METADATA);
        }

        $this->travel(31)->seconds();
        $this->fakeProvider([], $this->discoveryDocument(['authorization_endpoint' => 'https://user@home.example.test/authorize']));
        $this->assertRefusedWith(OidcException::FOREIGN_ENDPOINT);
    }

    public function test_a_discovery_fetch_is_capped_per_issuer_from_the_database(): void
    {
        $this->fakeProvider([], $this->discoveryDocument(['issuer' => 'https://evil.example.test']));
        $this->assertRefusedWith(OidcException::ISSUER_MISMATCH);

        // The in-process state of a new request is gone; the row is not.
        $this->app->forgetInstance(OidcDiscovery::class);
        $this->assertRefusedWith(OidcException::DISCOVERY_THROTTLED);
        $this->assertCount(1, $this->oidcRequestsTo('/.well-known/openid-configuration'));

        $this->travel(31)->seconds();
        $this->assertRefusedWith(OidcException::ISSUER_MISMATCH);
        $this->assertCount(2, $this->oidcRequestsTo('/.well-known/openid-configuration'));
    }

    public function test_an_unreachable_provider_keeps_the_cached_document_working(): void
    {
        $this->fakeProvider([$this->rsaKey()]);
        app(OidcDiscovery::class)->metadata($this->oidcIssuer);

        Http::fake(['*' => Http::response('down', 503)]);
        $this->travel(2)->days();

        $this->assertSame($this->oidcIssuer, app(OidcDiscovery::class)->metadata($this->oidcIssuer)->issuer);
    }

    /** @return iterable<string, array{string}> */
    public static function badIssuers(): iterable
    {
        foreach ([
            'plain http to a public host' => 'http://home.example.test',
            'query' => 'https://home.example.test?x=1',
            'fragment' => 'https://home.example.test#x',
            'user info' => 'https://user@home.example.test',
            'not a URL' => 'home.example.test',
            'file' => 'file:///etc/passwd',
            'too long' => 'https://home.example.test/'.'a',
        ] as $label => $issuer) {
            yield $label => [$label === 'too long' ? 'https://home.example.test/'.str_repeat('a', 300) : $issuer];
        }
    }

    #[DataProvider('badIssuers')]
    public function test_malformed_issuers_are_refused_before_any_request(string $issuer): void
    {
        Http::fake();

        $this->assertRefusedWith(OidcException::INVALID_ISSUER, $issuer);
        Http::assertNothingSent();
        $this->assertSame(0, OidcIssuer::query()->count());
    }
}
