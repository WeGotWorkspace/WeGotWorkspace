<?php

declare(strict_types=1);

namespace Tests\Feature\Federation\Provider;

use App\Models\FederationClientMetadata;
use App\Models\FederationFetchAttempt;
use App\Models\FederationGrant;
use App\Services\Calendars\HostIpResolver;
use App\Services\Federation\Provider\ClientMetadataFetcher;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Tests\Support\FakeHostIpResolver;

/**
 * An https `client_id` is a metadata document the home fetches only when the
 * switch is on and its origin is allowed. Everything else is a manual client.
 */
final class ClientMetadataTest extends ProviderTestCase
{
    private const CLIENT = 'https://host.example/.well-known/wgw-client.json';

    private FakeHostIpResolver $dns;

    protected function setUp(): void
    {
        parent::setUp();
        $this->dns = (new FakeHostIpResolver)->map('host.example', ['93.184.216.34']);
        $this->app->instance(HostIpResolver::class, $this->dns);
    }

    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    private function document(array $overrides = []): array
    {
        return array_merge([
            'client_id' => self::CLIENT,
            'client_name' => 'Host',
            'redirect_uris' => [self::REDIRECT],
            'backchannel_logout_uri' => 'https://host.example/federation/logout',
            'token_endpoint_auth_method' => 'none',
        ], $overrides);
    }

    private function fakeDocument(array $doc): void
    {
        Http::fake(['host.example/*' => Http::response($doc, 200, ['Content-Type' => 'application/json'])]);
    }

    private function authorize(?string $clientId = null)
    {
        $query = $this->authorizeQuery($clientId ?? self::CLIENT, $this->pkce()['challenge']);

        return $this->signedIn()->get('/oidc/authorize?'.http_build_query($query));
    }

    private function allow(): void
    {
        $this->enableProvider();
        $this->settings()->setAllowedOrigins(['https://host.example']);
    }

    public function test_an_allowed_origin_is_fetched_once_and_works(): void
    {
        $this->allow();
        $this->fakeDocument($this->document());

        $response = $this->authorize();
        $this->assertSame('/federation/consent', parse_url((string) $response->headers->get('Location'), PHP_URL_PATH));
        Http::assertSentCount(1);
        Http::assertSent(fn (Request $r): bool => $r->url() === self::CLIENT && $r->hasHeader('Accept', 'application/json'));

        // Cached: the second request does not fetch again.
        $this->authorize();
        Http::assertSentCount(1);
        $this->assertSame(1, FederationClientMetadata::query()->count());
    }

    public function test_the_whole_flow_works_with_a_metadata_client(): void
    {
        $this->allow();
        $this->fakeDocument($this->document());
        $pkce = $this->pkce();
        $code = $this->obtainCode(self::CLIENT, $pkce['challenge']);
        $this->postJson('/oidc/token', $this->tokenForm(self::CLIENT, $code, $pkce['verifier']))->assertOk();
        $grant = FederationGrant::query()->firstOrFail();
        $this->assertSame('https://host.example', $grant->host_origin);
        $this->assertSame('Host', $grant->client_name);
    }

    public function test_switch_off_makes_no_request(): void
    {
        $this->settings()->setAllowedOrigins(['https://host.example']);
        Http::fake();
        $this->get('/oidc/authorize?'.http_build_query($this->authorizeQuery(self::CLIENT, 'x')))->assertNotFound();
        Http::assertNothingSent();
    }

    public function test_empty_allow_list_allows_no_fetch_and_falls_back_to_manual_lookup(): void
    {
        $this->enableProvider();
        Http::fake();
        $this->authorize()->assertStatus(400)->assertJsonPath('error', 'invalid_client');
        Http::assertNothingSent();
        $this->assertSame(0, FederationFetchAttempt::query()->count());
    }

    public function test_unlisted_origin_makes_no_request(): void
    {
        $this->enableProvider();
        $this->settings()->setAllowedOrigins(['https://other.example']);
        Http::fake();
        $this->authorize()->assertStatus(400)->assertJsonPath('error', 'invalid_client');
        Http::assertNothingSent();
    }

    public function test_origin_match_is_exact_not_a_suffix_or_prefix(): void
    {
        $this->enableProvider();
        $this->settings()->setAllowedOrigins(['https://host.example']);
        Http::fake();
        foreach ([
            'https://evil-host.example/c.json',
            'https://host.example.evil.example/c.json',
            'https://sub.host.example/c.json',
            'https://host.example:8443/c.json',
            'https://host.example@evil.example/c.json',
            'http://host.example/c.json',
        ] as $clientId) {
            $this->authorize($clientId)->assertStatus(400);
        }
        Http::assertNothingSent();
    }

    public function test_a_manual_client_id_is_never_fetched(): void
    {
        $this->allow();
        Http::fake();
        $manual = $this->manualClient()['client_id'];
        $this->authorize($manual)->assertRedirect();
        Http::assertNothingSent();
    }

    public function test_metadata_on_another_origin_is_refused(): void
    {
        $this->allow();
        $this->fakeDocument($this->document(['redirect_uris' => ['https://evil.example/cb']]));
        $this->authorize()->assertStatus(400)->assertJsonPath('error', 'invalid_client');
        $this->assertSame(0, FederationClientMetadata::query()->count());
    }

    public function test_redirect_logout_and_post_logout_uris_must_share_the_client_origin(): void
    {
        $this->allow();
        foreach ([
            ['redirect_uris' => [self::REDIRECT, 'https://evil.example/cb']],
            ['backchannel_logout_uri' => 'https://evil.example/logout'],
            ['post_logout_redirect_uris' => ['https://evil.example/out']],
            ['redirect_uris' => ['http://host.example/cb']],
            ['redirect_uris' => ['https://host.example/cb#frag']],
            ['redirect_uris' => ['https://user@host.example/cb']],
            ['redirect_uris' => []],
            ['redirect_uris' => 'https://host.example/cb'],
            ['redirect_uris' => array_fill(0, 11, 'https://host.example/cb')],
        ] as $override) {
            $this->fakeDocument($this->document($override));
            FederationClientMetadata::query()->delete();
            $this->authorize()->assertStatus(400);
        }
    }

    public function test_the_document_must_name_itself_and_use_auth_method_none(): void
    {
        $this->allow();
        foreach ([
            ['client_id' => 'https://host.example/other.json'],
            ['client_id' => null],
            ['token_endpoint_auth_method' => 'client_secret_basic'],
        ] as $override) {
            $this->fakeDocument($this->document($override));
            $this->authorize()->assertStatus(400)->assertJsonPath('error', 'invalid_client');
        }
    }

    public function test_oversize_metadata_is_refused(): void
    {
        $this->allow();
        $this->fakeDocument($this->document(['pad' => str_repeat('x', ClientMetadataFetcher::MAX_BYTES + 10)]));
        $this->authorize()->assertStatus(400)->assertJsonPath('error', 'invalid_client');
        $this->assertSame(0, FederationClientMetadata::query()->count());
    }

    public function test_declared_oversize_length_is_refused(): void
    {
        $this->allow();
        Http::fake(['host.example/*' => Http::response($this->document(), 200, ['Content-Type' => 'application/json', 'Content-Length' => '99999'])]);
        $this->authorize()->assertStatus(400);
    }

    public function test_non_json_error_status_and_redirects_are_refused(): void
    {
        $this->allow();
        Http::fake([
            'host.example/html.json' => Http::response('<html>', 200, ['Content-Type' => 'text/html']),
            'host.example/missing.json' => Http::response('{}', 404, ['Content-Type' => 'application/json']),
            'host.example/moved.json' => Http::response('', 302, ['Location' => 'https://evil.example/c.json']),
            'host.example/list.json' => Http::response('[1,2]', 200, ['Content-Type' => 'application/json']),
        ]);
        foreach (['html', 'missing', 'moved', 'list'] as $name) {
            $this->authorize('https://host.example/'.$name.'.json')->assertStatus(400);
        }
        Http::assertSentCount(4);
        Http::assertNotSent(fn (Request $r): bool => str_contains($r->url(), 'evil.example'));
    }

    public function test_private_and_mapped_addresses_are_never_connected_to(): void
    {
        $this->allow();
        Http::fake();
        foreach (['10.0.0.5', '127.0.0.1', '169.254.169.254', '100.64.0.1', '::1', '::ffff:127.0.0.1', '64:ff9b::7f00:1'] as $ip) {
            $this->dns->map('host.example', [$ip]);
            FederationClientMetadata::query()->delete();
            $this->authorize()->assertStatus(400);
        }
        Http::assertNothingSent();
    }

    public function test_a_listed_non_default_port_is_used_for_the_fetch(): void
    {
        $this->enableProvider();
        $this->settings()->setAllowedOrigins(['https://host.example:8443']);
        Http::fake(['host.example:8443/*' => Http::response($this->document(['client_id' => 'https://host.example:8443/c.json', 'redirect_uris' => ['https://host.example:8443/cb'], 'backchannel_logout_uri' => 'https://host.example:8443/logout']), 200, ['Content-Type' => 'application/json'])]);
        $query = $this->authorizeQuery('https://host.example:8443/c.json', $this->pkce()['challenge'], ['redirect_uri' => 'https://host.example:8443/cb']);
        $response = $this->signedIn()->get('/oidc/authorize?'.http_build_query($query));
        $this->assertSame('/federation/consent', parse_url((string) $response->headers->get('Location'), PHP_URL_PATH), (string) $response->getContent());
        Http::assertSentCount(1);
    }

    public function test_fetches_per_origin_are_counted_in_the_database(): void
    {
        $this->allow();
        Http::fake(['host.example/*' => Http::response('{}', 404, ['Content-Type' => 'application/json'])]);
        for ($i = 0; $i < 10; $i++) {
            $this->authorize('https://host.example/c'.$i.'.json')->assertStatus(400);
        }
        Http::assertSentCount(10);
        // The 11th attempt in the same minute is refused before any request, whatever the path.
        $this->authorize('https://host.example/c-new.json')->assertStatus(429);
        Http::assertSentCount(10);
        $this->assertSame(10, FederationFetchAttempt::query()->count());

        $this->travel(2)->minutes();
        $this->authorize('https://host.example/c-later.json')->assertStatus(400);
        Http::assertSentCount(11);
    }

    public function test_cached_metadata_is_refreshed_after_an_hour(): void
    {
        $this->allow();
        Http::fake(['host.example/*' => Http::sequence()
            ->push($this->document(), 200, ['Content-Type' => 'application/json'])
            ->push($this->document(['client_name' => 'Renamed']), 200, ['Content-Type' => 'application/json'])]);
        $this->authorize();
        $this->travel(61)->minutes();
        $this->authorize();
        $this->assertSame('Renamed', FederationClientMetadata::query()->firstOrFail()->name);
    }

    public function test_the_token_endpoint_never_fetches(): void
    {
        $this->allow();
        Http::fake();
        $this->postJson('/oidc/token', ['grant_type' => 'authorization_code', 'client_id' => self::CLIENT, 'code' => 'x', 'redirect_uri' => self::REDIRECT, 'code_verifier' => str_repeat('a', 43)])
            ->assertStatus(401);
        Http::assertNothingSent();
    }

    public function test_the_token_endpoint_refuses_a_client_once_its_origin_leaves_the_allow_list(): void
    {
        $this->allow();
        $this->fakeDocument($this->document());
        $pkce = $this->pkce();
        $code = $this->obtainCode(self::CLIENT, $pkce['challenge']);
        $this->settings()->setAllowedOrigins([]);
        $this->postJson('/oidc/token', $this->tokenForm(self::CLIENT, $code, $pkce['verifier']))->assertStatus(401);
    }
}
