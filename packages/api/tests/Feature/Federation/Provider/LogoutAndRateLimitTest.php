<?php

declare(strict_types=1);

namespace Tests\Feature\Federation\Provider;

use App\Models\FederationGrant;
use Illuminate\Support\Facades\Auth;

final class LogoutAndRateLimitTest extends ProviderTestCase
{
    private string $clientId = '';

    private string $idToken = '';

    protected function setUp(): void
    {
        parent::setUp();
        $this->enableProvider();
        $this->clientId = $this->manualClient()['client_id'];
        $pkce = $this->pkce();
        $code = $this->obtainCode($this->clientId, $pkce['challenge'], 'openid');
        $this->idToken = (string) $this->postJson('/oidc/token', $this->tokenForm($this->clientId, $code, $pkce['verifier']))->assertOk()->json('id_token');
    }

    public function test_logout_needs_a_valid_id_token_hint_and_changes_nothing_without_one(): void
    {
        foreach ([[], ['id_token_hint' => 'garbage'], ['id_token_hint' => substr($this->idToken, 0, -4).'AAAA'], ['id_token_hint' => ['x']]] as $query) {
            $this->signedIn()->get('/oidc/logout?'.http_build_query($query))->assertStatus(400);
            $this->assertAuthenticated('web');
        }
    }

    public function test_logout_ends_the_home_session_only(): void
    {
        $this->signedIn()->get('/oidc/logout?'.http_build_query(['id_token_hint' => $this->idToken]))
            ->assertOk()->assertJsonPath('status', 'signed_out');
        $this->assertGuest('web');
        // The grant is untouched: the host can still refresh.
        $this->assertSame(1, FederationGrant::query()->whereNull('revoked_at')->count());
    }

    public function test_logout_hint_of_another_person_does_not_sign_the_current_one_out(): void
    {
        $this->signedIn('carol')->get('/oidc/logout?'.http_build_query(['id_token_hint' => $this->idToken]))->assertStatus(400);
        $this->assertAuthenticated('web');

        $this->signedIn()->get('/oidc/logout?'.http_build_query(['id_token_hint' => $this->idToken]))->assertOk();
        $this->assertGuest('web');
    }

    public function test_logout_redirects_only_to_a_registered_uri_and_returns_state(): void
    {
        $this->signedIn()->get('/oidc/logout?'.http_build_query(['id_token_hint' => $this->idToken, 'post_logout_redirect_uri' => 'https://evil.example/out']))->assertStatus(400);
        $this->assertAuthenticated('web');

        $response = $this->signedIn()->get('/oidc/logout?'.http_build_query(['id_token_hint' => $this->idToken, 'post_logout_redirect_uri' => 'https://host.example/signed-out', 'state' => 'abc']));
        $response->assertRedirect('https://host.example/signed-out?state=abc');
    }

    public function test_logout_hint_for_another_client_id_is_refused(): void
    {
        $this->signedIn()->get('/oidc/logout?'.http_build_query(['id_token_hint' => $this->idToken, 'client_id' => 'wgw_other']))->assertStatus(400);
    }

    public function test_an_access_token_of_the_api_is_not_an_id_token_hint(): void
    {
        $bearer = $this->issueBearerTokenFor('bob');
        $this->signedIn()->get('/oidc/logout?'.http_build_query(['id_token_hint' => $bearer]))->assertStatus(400);
    }

    public function test_authorize_and_token_are_limited_per_client_address_and_unknown_ids_mint_no_keys(): void
    {
        // The host's server calls the token endpoint with no session.
        Auth::guard('web')->forgetUser();
        $limited = null;
        for ($i = 0; $i < 70; $i++) {
            // Every request names a new client_id: the caller cannot mint a fresh allowance this way.
            $status = $this->postJson('/oidc/token', ['grant_type' => 'authorization_code', 'client_id' => 'wgw_unknown_'.$i])->status();
            if ($status === 429) {
                $limited = $i;
                break;
            }
            $this->assertSame(401, $status);
        }
        $this->assertNotNull($limited, 'The token endpoint must limit one address.');
        $this->assertLessThanOrEqual(60, $limited);
        $this->postJson('/oidc/token', ['grant_type' => 'authorization_code', 'client_id' => 'wgw_unknown_new'])
            ->assertStatus(429)->assertHeader('Retry-After');
        $this->get('/oidc/authorize?client_id=wgw_unknown_new')->assertStatus(429);
        // Discovery has its own allowance.
        $this->getJson('/.well-known/openid-configuration')->assertOk();
        // A different address has its own.
        $this->withServerVariables(['REMOTE_ADDR' => '203.0.113.9'])
            ->postJson('/oidc/token', ['grant_type' => 'authorization_code', 'client_id' => 'wgw_unknown_other'])->assertStatus(401);
    }
}
