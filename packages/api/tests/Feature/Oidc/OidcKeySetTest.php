<?php

declare(strict_types=1);

namespace Tests\Feature\Oidc;

use App\Services\Oidc\OidcDiscovery;
use App\Services\Oidc\OidcException;
use App\Services\Oidc\OidcKeySet;
use App\Services\Oidc\OidcProviderMetadata;
use Illuminate\Support\Facades\Http;
use Tests\Support\FakesOidcProvider;
use Tests\Support\WgwDatabaseTestCase;

/**
 * T9: key rotation works, and made-up `kid` values cannot make the host
 * refetch forever.
 */
final class OidcKeySetTest extends WgwDatabaseTestCase
{
    use FakesOidcProvider;

    private OidcProviderMetadata $metadata;

    protected function setUp(): void
    {
        parent::setUp();
        $this->bindDns();
    }

    /** @param list<array{jwk: array<string, string>}> $keys */
    private function provider(array $keys): void
    {
        $this->fakeProvider($keys);
        $this->metadata = app(OidcDiscovery::class)->metadata($this->oidcIssuer);
    }

    private function keys(): OidcKeySet
    {
        // A new request: nothing is remembered in the process.
        $this->app->forgetInstance(OidcKeySet::class);

        return app(OidcKeySet::class);
    }

    public function test_unknown_kid_refetch_is_capped(): void
    {
        $this->provider([$this->rsaKey('current')]);

        $this->assertNotNull($this->keys()->keyFor($this->metadata, 'current'));
        $this->assertCount(1, $this->oidcRequestsTo('/jwks'));

        // A flood of made-up kids: the first may refetch once... but the key set was
        // fetched a moment ago, so none of them may.
        for ($i = 0; $i < 50; $i++) {
            $this->assertNull($this->keys()->keyFor($this->metadata, 'made-up-'.$i));
        }
        $this->assertCount(1, $this->oidcRequestsTo('/jwks'));

        // After the window, exactly one refetch serves any number of unknown kids.
        $this->travel(301)->seconds();
        for ($i = 0; $i < 50; $i++) {
            $this->assertNull($this->keys()->keyFor($this->metadata, 'made-up-'.$i));
        }
        $this->assertCount(2, $this->oidcRequestsTo('/jwks'));
    }

    public function test_a_rotated_key_is_found_after_one_refetch(): void
    {
        $old = $this->rsaKey('old');
        $this->provider([$old]);
        $this->keys()->keyFor($this->metadata, 'old');

        $new = $this->rsaKey('new');
        $this->fakeProvider([$old, $new]);

        $this->assertNull($this->keys()->keyFor($this->metadata, 'new'), 'refetch is not allowed yet');
        $this->travel(301)->seconds();
        $found = $this->keys()->keyFor($this->metadata, 'new');
        $this->assertSame($new['pem'], $found['pem'] ?? null);
        $this->assertNotNull($this->keys()->keyFor($this->metadata, 'old'), 'the previous key still verifies');
    }

    public function test_a_withdrawn_key_stops_verifying_after_the_next_refresh(): void
    {
        $old = $this->rsaKey('old');
        $this->provider([$old, $this->rsaKey('current')]);
        $this->assertNotNull($this->keys()->keyFor($this->metadata, 'old'));

        $this->fakeProvider([$this->rsaKey('current')]);
        $this->travel(3601)->seconds();

        $this->assertNull($this->keys()->keyFor($this->metadata, 'old'));
    }

    public function test_a_provider_that_goes_down_does_not_break_keys_that_are_cached(): void
    {
        $this->provider([$this->rsaKey('current')]);
        $this->keys()->keyFor($this->metadata, 'current');

        Http::fake(['*' => Http::response('down', 503)]);
        $this->travel(3601)->seconds();

        $this->assertNotNull($this->keys()->keyFor($this->metadata, 'current'));
    }

    public function test_the_first_fetch_failing_refuses(): void
    {
        $this->provider([]);
        Http::fake(['*' => Http::response('down', 503)]);

        $this->expectException(OidcException::class);
        $this->keys()->keyFor($this->metadata, 'anything');
    }

    public function test_a_key_set_of_more_than_twenty_keys_is_refused(): void
    {
        $keys = [];
        for ($i = 0; $i < 21; $i++) {
            $keys[] = $this->ecKey('k'.$i);
        }
        $this->provider($keys);

        try {
            $this->keys()->keyFor($this->metadata, 'k0');
            $this->fail('Expected a refusal');
        } catch (OidcException $e) {
            $this->assertSame(OidcException::KEYS_UNAVAILABLE, $e->reason);
        }

        $this->travel(301)->seconds();
        $this->fakeProvider(array_slice($keys, 0, 20));
        $this->assertNotNull($this->keys()->keyFor($this->metadata, 'k19'));
    }

    public function test_keys_the_layer_cannot_use_are_ignored(): void
    {
        $good = $this->ecKey('good');
        $oct = ['jwk' => ['kty' => 'oct', 'kid' => 'secret', 'k' => 'c2VjcmV0']];
        $this->provider([$oct, $good]);

        $this->assertNull($this->keys()->keyFor($this->metadata, 'secret'));
        $this->assertNotNull($this->keys()->keyFor($this->metadata, 'good'));
    }
}
