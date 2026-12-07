<?php

declare(strict_types=1);

namespace Tests\Feature\Federation\Provider;

use App\Models\FederationAuthCode;
use App\Models\FederationGrant;
use App\Models\User;
use App\Services\Federation\Provider\ConsentRequestToken;
use App\Services\Federation\Provider\GrantService;
use App\Services\Mcp\ConsentIntent;
use Illuminate\Support\Facades\Auth;

final class AuthorizeTest extends ProviderTestCase
{
    private string $clientId = '';

    protected function setUp(): void
    {
        parent::setUp();
        $this->enableProvider();
        $this->clientId = $this->manualClient()['client_id'];
    }

    private function url(array $overrides = [], ?string $challenge = null): string
    {
        return '/oidc/authorize?'.http_build_query($this->authorizeQuery($this->clientId, $challenge ?? $this->pkce()['challenge'], $overrides));
    }

    // --- bypass attempts before the redirect URI is trusted: never redirect ---

    public function test_wrong_redirect_uri_is_refused_without_a_redirect(): void
    {
        $response = $this->signedIn()->get($this->url(['redirect_uri' => 'https://evil.example/cb']));
        $response->assertStatus(400)->assertJsonPath('error', 'invalid_request');
        $this->assertNull($response->headers->get('Location'));
    }

    public function test_redirect_uri_must_match_byte_for_byte(): void
    {
        foreach ([self::REDIRECT.'/', self::REDIRECT.'?x=1', strtoupper(self::REDIRECT), 'https://host.example.evil.example/federation/callback', 'https://host.example@evil.example/federation/callback'] as $uri) {
            $response = $this->signedIn()->get($this->url(['redirect_uri' => $uri]));
            $response->assertStatus(400);
            $this->assertNull($response->headers->get('Location'), $uri);
        }
    }

    public function test_missing_redirect_uri_and_unknown_client_never_redirect(): void
    {
        $query = $this->authorizeQuery($this->clientId, $this->pkce()['challenge']);
        unset($query['redirect_uri']);
        $this->signedIn()->get('/oidc/authorize?'.http_build_query($query))->assertStatus(400);
        $this->signedIn()->get('/oidc/authorize?'.http_build_query($this->authorizeQuery('wgw_unknown', 'x')))->assertStatus(400)
            ->assertJsonPath('error', 'invalid_client');
    }

    public function test_array_and_oversize_parameters_are_refused(): void
    {
        $this->get('/oidc/authorize?client_id[]=a&redirect_uri='.urlencode(self::REDIRECT))->assertStatus(400);
        $this->get('/oidc/authorize?client_id='.str_repeat('a', 800))->assertStatus(400);
    }

    // --- errors after the redirect URI is trusted go back to the client ---

    public function test_pkce_is_required_and_only_s256(): void
    {
        $query = $this->authorizeQuery($this->clientId, $this->pkce()['challenge']);
        unset($query['code_challenge']);
        $this->assertErrorRedirect($this->signedIn()->get('/oidc/authorize?'.http_build_query($query)), 'invalid_request');
        $this->assertErrorRedirect($this->signedIn()->get($this->url(['code_challenge_method' => 'plain'])), 'invalid_request');
        $this->assertErrorRedirect($this->signedIn()->get($this->url(['code_challenge' => 'short'])), 'invalid_request');
    }

    public function test_response_type_is_fixed_to_code(): void
    {
        foreach (['token', 'id_token', 'code id_token', 'none'] as $type) {
            $this->assertErrorRedirect($this->signedIn()->get($this->url(['response_type' => $type])), 'unsupported_response_type');
        }
    }

    public function test_request_objects_and_other_response_modes_are_refused(): void
    {
        $this->assertErrorRedirect($this->signedIn()->get($this->url(['request' => 'eyJ'])), 'request_not_supported');
        $this->assertErrorRedirect($this->signedIn()->get($this->url(['request_uri' => 'https://evil.example/r'])), 'request_uri_not_supported');
        $this->assertErrorRedirect($this->signedIn()->get($this->url(['response_mode' => 'fragment'])), 'invalid_request');
    }

    public function test_openid_scope_is_required(): void
    {
        $this->assertErrorRedirect($this->signedIn()->get($this->url(['scope' => 'offline_access'])), 'invalid_scope');
    }

    private function assertErrorRedirect($response, string $error): void
    {
        $location = (string) $response->headers->get('Location');
        $this->assertStringStartsWith(self::REDIRECT.'?', $location, 'Expected a redirect to the client for '.$error);
        parse_str((string) parse_url($location, PHP_URL_QUERY), $q);
        $this->assertSame($error, $q['error'] ?? null);
        $this->assertSame('st-1', $q['state'] ?? null);
        $this->assertSame($this->settings()->issuer(), $q['iss'] ?? null);
        $this->assertArrayNotHasKey('code', $q);
    }

    // --- sign-in ---

    public function test_a_person_without_a_web_session_goes_to_the_existing_web_sign_in(): void
    {
        $response = $this->get($this->url());
        $response->assertRedirect(route('login'));
        $this->assertStringContainsString('/oidc/authorize?', (string) session('url.intended'));
        $this->assertStringContainsString('client_id='.$this->clientId, (string) session('url.intended'));

        $this->get('/oauth/session')->assertRedirect();
        $this->assertStringContainsString('/login?', (string) $this->get('/oauth/session')->headers->get('Location'));
    }

    public function test_web_sign_in_returns_to_the_federation_authorize_url(): void
    {
        $intended = url('/oidc/authorize?client_id='.$this->clientId.'&state=a');
        $this->signedIn()->withSession(['url.intended' => $intended])->get('/oauth/session')
            ->assertRedirect('/oidc/authorize?client_id='.$this->clientId.'&state=a');
    }

    public function test_web_sign_in_works_while_assistants_are_off_only_when_workspace_sign_in_is_on(): void
    {
        $this->setAppSetting('mcp_enabled', false);
        $this->get('/oauth/session')->assertRedirect();
        $this->settings()->setEnabled(false);
        $this->get('/oauth/session')->assertStatus(403);
    }

    public function test_sign_in_records_when_and_how_for_the_id_token(): void
    {
        $response = $this->withSession(['mcp_login_intent' => app(ConsentIntent::class)->issue('_login', 'session')])
            ->postJson('/oauth/session', ['username' => 'bob', 'password' => 'secret']);
        $response->assertOk();
        $this->assertSame(['pwd'], session('wgw_auth_amr'));
        $this->assertEqualsWithDelta(time(), (int) session('wgw_auth_time'), 5);
    }

    public function test_a_session_without_a_sign_in_record_signs_in_again(): void
    {
        $user = User::query()->where('username', 'bob')->firstOrFail();
        $this->actingAs($user, 'web')->get($this->url())->assertRedirect(route('login'));
    }

    public function test_prompt_login_forces_a_fresh_sign_in_and_does_not_loop(): void
    {
        $response = $this->signedIn()->get($this->url(['prompt' => 'login consent']));
        $response->assertRedirect(route('login'));
        $this->assertGuest('web');
        $intended = (string) session('url.intended');
        parse_str((string) parse_url($intended, PHP_URL_QUERY), $q);
        $this->assertSame('consent', $q['prompt']);
    }

    public function test_max_age_forces_a_fresh_sign_in_when_the_session_is_older(): void
    {
        $response = $this->signedIn('bob', time() - 600)->get($this->url(['max_age' => '300']));
        $response->assertRedirect(route('login'));
        $this->assertArrayNotHasKey('max_age', $this->intendedQuery());
    }

    public function test_max_age_zero_always_signs_in_again_and_a_young_session_is_kept(): void
    {
        $this->signedIn()->get($this->url(['max_age' => '0']))->assertRedirect(route('login'));
        $this->assertConsentRedirect($this->signedIn('bob', time() - 10)->get($this->url(['max_age' => '300'])));
    }

    /** @return array<string, string> */
    private function intendedQuery(): array
    {
        parse_str((string) parse_url((string) session('url.intended'), PHP_URL_QUERY), $q);

        return $q;
    }

    public function test_prompt_none_never_shows_a_screen(): void
    {
        $this->assertErrorRedirect($this->get($this->url(['prompt' => 'none'])), 'login_required');
        $this->assertErrorRedirect($this->signedIn()->get($this->url(['prompt' => 'none'])), 'consent_required');
    }

    public function test_a_disabled_person_cannot_start_an_authorization(): void
    {
        User::query()->where('username', 'bob')->update(['enabled' => false]);
        $this->signedIn()->get($this->url())->assertRedirect(route('login'));
    }

    // --- consent and code ---

    public function test_without_a_grant_the_browser_goes_to_consent_and_nothing_is_issued(): void
    {
        $response = $this->signedIn()->get($this->url());
        $this->assertConsentRedirect($response);
        $this->assertSame(0, FederationAuthCode::query()->count());
        $this->assertSame(0, FederationGrant::query()->count());
    }

    public function test_consent_details_name_the_host_and_the_person(): void
    {
        $token = $this->consentToken();
        $this->signedIn()->getJson('/oidc/consent?request='.urlencode($token))->assertOk()
            ->assertJsonPath('host_origin', 'https://host.example')
            ->assertJsonPath('client_name', 'Host workspace')
            ->assertJsonPath('username', 'bob')
            ->assertJsonPath('offline_access', true);
    }

    public function test_allow_creates_a_grant_and_redirects_with_code_state_and_iss(): void
    {
        $token = $this->consentToken();
        $response = $this->signedIn()->postJson('/oidc/consent', ['request' => $token, 'decision' => 'allow'])->assertOk();
        parse_str((string) parse_url((string) $response->json('redirect'), PHP_URL_QUERY), $q);
        $this->assertNotEmpty($q['code']);
        $this->assertSame('st-1', $q['state']);
        $this->assertSame($this->settings()->issuer(), $q['iss']);
        $this->assertSame(1, FederationGrant::query()->where('username', 'bob')->whereNull('revoked_at')->count());
        $this->assertStringStartsWith(self::REDIRECT.'?', (string) $response->json('redirect'));
    }

    public function test_deny_redirects_with_access_denied_and_creates_no_grant(): void
    {
        $token = $this->consentToken();
        $response = $this->signedIn()->postJson('/oidc/consent', ['request' => $token, 'decision' => 'deny'])->assertOk();
        parse_str((string) parse_url((string) $response->json('redirect'), PHP_URL_QUERY), $q);
        $this->assertSame('access_denied', $q['error']);
        $this->assertSame(0, FederationGrant::query()->count());
    }

    public function test_an_existing_grant_skips_consent(): void
    {
        $this->obtainCode($this->clientId, $this->pkce()['challenge']);
        $response = $this->signedIn()->get($this->url());
        $this->assertStringStartsWith(self::REDIRECT.'?code=', (string) $response->headers->get('Location'));
        $this->assertSame(1, FederationGrant::query()->count());
    }

    public function test_prompt_consent_asks_again_and_a_revoked_grant_asks_again(): void
    {
        $this->obtainCode($this->clientId, $this->pkce()['challenge']);
        $this->assertConsentRedirect($this->signedIn()->get($this->url(['prompt' => 'consent'])));

        $grant = FederationGrant::query()->firstOrFail();
        app(GrantService::class)->revoke($grant);
        $this->assertConsentRedirect($this->signedIn()->get($this->url()));
    }

    public function test_consent_token_is_bound_to_the_person_and_expires(): void
    {
        $token = $this->consentToken();
        $this->signedIn('carol')->postJson('/oidc/consent', ['request' => $token, 'decision' => 'allow'])->assertStatus(400);
        $this->signedIn()->postJson('/oidc/consent', ['request' => 'garbage', 'decision' => 'allow'])->assertStatus(400);
        $this->signedIn()->postJson('/oidc/consent', ['request' => $token, 'decision' => 'maybe'])->assertStatus(400);

        $this->travel(11)->minutes();
        $this->signedIn()->postJson('/oidc/consent', ['request' => $token, 'decision' => 'allow'])->assertStatus(400);
        $this->assertSame(0, FederationGrant::query()->count());
    }

    public function test_consent_post_from_another_origin_is_refused(): void
    {
        $token = $this->consentToken();
        $this->signedIn()->withHeader('Origin', 'https://evil.example')
            ->postJson('/oidc/consent', ['request' => $token, 'decision' => 'allow'])->assertStatus(403);
        $this->assertSame(0, FederationGrant::query()->count());
    }

    public function test_consent_needs_a_web_session(): void
    {
        $token = $this->consentToken();
        Auth::guard('web')->forgetUser();
        $this->postJson('/oidc/consent', ['request' => $token, 'decision' => 'allow'])->assertStatus(401);
        $this->getJson('/oidc/consent?request='.urlencode($token))->assertStatus(401);
    }

    private function assertConsentRedirect($response): void
    {
        $this->assertSame('/federation/consent', parse_url((string) $response->headers->get('Location'), PHP_URL_PATH));
    }

    private function consentToken(): string
    {
        $response = $this->signedIn()->get($this->url());
        parse_str((string) parse_url((string) $response->headers->get('Location'), PHP_URL_QUERY), $q);
        $this->assertNotEmpty($q['request'] ?? null);
        $this->assertTrue(strlen((string) $q['request']) > 10);
        $this->assertInstanceOf(ConsentRequestToken::class, app(ConsentRequestToken::class));

        return (string) $q['request'];
    }

    public function test_a_scope_increase_needs_a_new_consent(): void
    {
        $pkce = $this->pkce();
        $this->obtainCode($this->clientId, $pkce['challenge'], 'openid');

        $response = $this->signedIn()->get($this->url(['scope' => 'openid offline_access']));
        $this->assertSame('/federation/consent', parse_url((string) $response->headers->get('Location'), PHP_URL_PATH));
        $this->assertSame(1, FederationAuthCode::query()->count());

        $none = $this->signedIn()->get($this->url(['scope' => 'openid offline_access', 'prompt' => 'none']));
        $this->assertStringContainsString('error=consent_required', (string) $none->headers->get('Location'));

        // The same scopes again need no screen; after the second allow, offline_access is covered.
        $this->obtainCode($this->clientId, $pkce['challenge'], 'openid offline_access');
        $again = $this->signedIn()->get($this->url(['scope' => 'openid offline_access']));
        $this->assertStringContainsString('code=', (string) $again->headers->get('Location'));
    }
}
