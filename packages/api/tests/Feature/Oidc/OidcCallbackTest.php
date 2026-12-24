<?php

declare(strict_types=1);

namespace Tests\Feature\Oidc;

use App\Models\ApiRefreshToken;
use App\Models\OidcFlow;
use App\Services\Oidc\OidcClient;
use App\Services\Oidc\OidcException;
use App\Services\Oidc\OidcFlowCookie;
use App\Services\Oidc\OidcPurposeRegistry;
use App\Services\Oidc\OidcRelyingParty;
use Illuminate\Http\Client\Request;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\FakesOidcProvider;
use Tests\Support\RecordingOidcHandler;
use Tests\Support\WgwDatabaseTestCase;

/**
 * T7 and T8 at the layer, plus the whole happy path for each client
 * authentication method: the callback binds a flow to a browser, checks every
 * parameter, redeems the code with PKCE and hands verified claims to the
 * handler.
 */
final class OidcCallbackTest extends WgwDatabaseTestCase
{
    use FakesOidcProvider;

    private RecordingOidcHandler $handler;

    /** @var array{private: \OpenSSLAsymmetricKey, kid: string, jwk: array<string, string>, pem: string} */
    private array $key;

    protected function setUp(): void
    {
        parent::setUp();
        config(['app.url' => 'https://host.example.test']);
        $this->bindDns();
        $this->key = $this->rsaKey();
        $this->fakeProvider([$this->key]);
        $this->handler = new RecordingOidcHandler('test', 'the-client-secret');
        app(OidcPurposeRegistry::class)->register($this->handler);
    }

    /**
     * Starts a flow and returns what the provider and the browser would see.
     *
     * @param  list<string>  $scopes
     * @param  array<string, mixed>  $context
     * @return array{query: array<string, string>, cookie: string, url: string}
     */
    private function start(OidcClient $client = new OidcClient('https://host.example.test/client.json'), array $scopes = ['offline_access'], array $context = ['invitation' => 7], ?int $maxAge = null): array
    {
        $start = app(OidcRelyingParty::class)->begin('test', $this->oidcIssuer, $client, $scopes, $context, $maxAge);
        parse_str((string) parse_url($start->url, PHP_URL_QUERY), $query);

        return ['query' => $query, 'cookie' => $start->cookie->getValue(), 'url' => $start->url];
    }

    /** Token endpoint that answers like a good provider for the flow it was started with. */
    private function goodProvider(array $started, array $claimOverrides = [], ?array $key = null, ?string $refresh = 'home-refresh-token'): void
    {
        $this->oidcTokenResponder = function (Request $request) use ($started, $claimOverrides, $key, $refresh): array {
            $body = ['id_token' => $this->signedToken($this->idClaims($started['query']['nonce'], $claimOverrides), $key ?? $this->key), 'token_type' => 'Bearer'];
            if ($refresh !== null) {
                $body['refresh_token'] = $refresh;
            }

            return $body;
        };
    }

    /**
     * @param  array<string, string>  $query
     */
    private function callbackWith(array $query, ?string $cookie, array $server = []): TestResponse
    {
        return $this->call('GET', '/api/v1/oidc/callback', $query, $cookie === null ? [] : [OidcFlowCookie::NAME => $cookie], [], $server);
    }

    /** @return array<string, string> */
    private function good(array $started, array $override = []): array
    {
        return array_merge(['code' => 'auth-code', 'state' => $started['query']['state'], 'iss' => $this->oidcIssuer], $override);
    }

    public function test_the_authorization_request_carries_state_nonce_pkce_and_the_fixed_redirect_uri(): void
    {
        $this->fakeProvider([$this->key]);
        $started = $this->start();
        $q = $started['query'];

        $this->assertStringStartsWith($this->oidcIssuer.'/authorize?', $started['url']);
        $this->assertSame('code', $q['response_type']);
        $this->assertSame('https://host.example.test/client.json', $q['client_id']);
        $this->assertSame('https://host.example.test/api/v1/oidc/callback', $q['redirect_uri']);
        $this->assertSame('openid offline_access', $q['scope']);
        $this->assertSame('S256', $q['code_challenge_method']);
        $this->assertSame(43, strlen($q['code_challenge']));
        $this->assertGreaterThanOrEqual(43, strlen($q['state']));
        $this->assertGreaterThanOrEqual(43, strlen($q['nonce']));
        $this->assertArrayNotHasKey('max_age', $q);
        $this->assertArrayNotHasKey('code_verifier', $q);
        $this->assertStringNotContainsString($started['cookie'], $started['url'], 'the flow id never travels to the provider');
    }

    public function test_max_age_asks_for_a_fresh_sign_in(): void
    {
        $this->fakeProvider([$this->key]);
        $q = $this->start(maxAge: 300)['query'];

        $this->assertSame('300', $q['max_age']);
        $this->assertSame('login', $q['prompt']);
    }

    public function test_the_flow_cookie_is_http_only_lax_and_scoped_to_the_callback(): void
    {
        $this->fakeProvider([$this->key]);
        $cookie = app(OidcRelyingParty::class)->begin('test', $this->oidcIssuer, new OidcClient($this->oidcClientId))->cookie;

        $this->assertTrue($cookie->isHttpOnly());
        $this->assertSame('lax', $cookie->getSameSite());
        $this->assertSame('/api/v1/oidc/callback', $cookie->getPath());
        $this->assertSame(OidcFlowCookie::NAME, $cookie->getName());
        $this->assertLessThanOrEqual(time() + 600, $cookie->getExpiresTime());
    }

    public function test_a_good_callback_redeems_the_code_with_pkce_and_hands_verified_claims_to_the_handler(): void
    {
        $started = $this->start();
        $this->goodProvider($started);

        $response = $this->callbackWith($this->good($started), $started['cookie']);

        $response->assertRedirect('/done');
        $this->assertCount(1, $this->handler->completed);
        $signIn = $this->handler->completed[0];
        $this->assertSame('subject-1', $signIn->subject());
        $this->assertSame('anna', $signIn->claims['preferred_username']);
        $this->assertSame('home-refresh-token', $signIn->refreshToken);
        $this->assertSame(['invitation' => 7], $signIn->flow->data);
        $this->assertSame('test', $signIn->flow->purpose);

        $token = $this->oidcRequestsTo('/token')[0];
        $form = $token->data();
        $this->assertSame('authorization_code', $form['grant_type']);
        $this->assertSame('auth-code', $form['code']);
        $this->assertSame('https://host.example.test/api/v1/oidc/callback', $form['redirect_uri']);
        $this->assertSame($started['query']['code_challenge'], rtrim(strtr(base64_encode(hash('sha256', $form['code_verifier'], true)), '+/', '-_'), '='));
        $this->assertSame('https://host.example.test/client.json', $form['client_id']);
        $this->assertArrayNotHasKey('client_secret', $form);
        $this->assertFalse($token->hasHeader('Authorization'));

        $this->assertStringContainsString(OidcFlowCookie::NAME.'=deleted', (string) $response->headers->get('Set-Cookie'));
        $this->assertStringContainsString('no-store', (string) $response->headers->get('Cache-Control'));
        $this->assertSame('no-referrer', $response->headers->get('Referrer-Policy'));
    }

    public function test_the_secret_goes_by_basic_authentication_when_the_client_is_confidential(): void
    {
        $started = $this->start(new OidcClient('client:id', OidcClient::AUTH_BASIC));
        $this->goodProvider($started, ['aud' => 'client:id']);

        $this->callbackWith($this->good($started), $started['cookie'])->assertRedirect('/done');

        $token = $this->oidcRequestsTo('/token')[0];
        $this->assertSame('Basic '.base64_encode('client%3Aid:the-client-secret'), $token->header('Authorization')[0]);
        $this->assertArrayNotHasKey('client_secret', $token->data());
        $this->assertArrayNotHasKey('client_id', $token->data());
    }

    public function test_the_secret_goes_in_the_body_for_client_secret_post(): void
    {
        $started = $this->start(new OidcClient('post-client', OidcClient::AUTH_POST));
        $this->goodProvider($started, ['aud' => 'post-client']);

        $this->callbackWith($this->good($started), $started['cookie'])->assertRedirect('/done');

        $form = $this->oidcRequestsTo('/token')[0]->data();
        $this->assertSame('the-client-secret', $form['client_secret']);
        $this->assertSame('post-client', $form['client_id']);
    }

    public function test_a_confidential_client_without_a_secret_never_calls_the_token_endpoint(): void
    {
        app(OidcPurposeRegistry::class)->register(new RecordingOidcHandler('test', null));
        $started = $this->start(new OidcClient('post-client', OidcClient::AUTH_BASIC));
        $this->goodProvider($started);

        $this->callbackWith($this->good($started), $started['cookie'])->assertStatus(400);

        $this->assertCount(0, $this->oidcRequestsTo('/token'));
    }

    public function test_cookie_mismatch_refused(): void
    {
        $victim = $this->start();
        $this->goodProvider($victim);
        $attacker = $this->start();

        // The attacker hands the victim a callback link for the attacker's flow:
        // the victim's browser has no cookie, or a cookie of its own flow.
        $this->callbackWith($this->good($attacker), null)->assertStatus(400);
        $this->callbackWith($this->good($attacker), $victim['cookie'])->assertStatus(400);
        $this->callbackWith($this->good($attacker), 'not-a-flow-id')->assertStatus(400);
        $this->callbackWith($this->good($attacker), $attacker['cookie'].'x')->assertStatus(400);

        $this->assertSame([], $this->handler->completed);
        $this->assertCount(0, $this->oidcRequestsTo('/token'), 'no code was redeemed');
        // The mismatch did not burn the attacker's own flow, nor the victim's.
        $this->assertNull(OidcFlow::query()->where('flow_hash', hash('sha256', $attacker['cookie']))->value('consumed_at'));
        $this->callbackWith($this->good($victim), $victim['cookie'])->assertRedirect('/done');
    }

    public function test_a_callback_replay_is_refused(): void
    {
        $started = $this->start();
        $this->goodProvider($started);

        $this->callbackWith($this->good($started), $started['cookie'])->assertRedirect('/done');
        $this->callbackWith($this->good($started), $started['cookie'])->assertStatus(400);

        $this->assertCount(1, $this->handler->completed);
        $this->assertCount(1, $this->oidcRequestsTo('/token'));
    }

    public function test_a_callback_after_ten_minutes_is_refused(): void
    {
        $started = $this->start();
        $this->goodProvider($started);

        $this->travel(11)->minutes();

        $this->callbackWith($this->good($started), $started['cookie'])->assertStatus(400);
        $this->assertSame([], $this->handler->completed);
        $this->assertSame(OidcException::FLOW_UNUSABLE, $this->handler->lastFailureReason());
        $this->assertCount(0, $this->oidcRequestsTo('/token'));
    }

    /** @return array<string, array{array<string, mixed>, string}> */
    public static function badCallbacks(): array
    {
        return [
            'wrong state' => [['state' => 'another-state'], OidcException::STATE_MISMATCH],
            'missing state' => [['state' => null], OidcException::STATE_MISMATCH],
            'array state' => [['state' => ['a']], OidcException::STATE_MISMATCH],
            'iss of another issuer (mix-up)' => [['iss' => 'https://evil.example.test'], OidcException::ISS_MISMATCH],
            'iss missing though advertised' => [['iss' => null], OidcException::ISS_MISSING],
            'provider error' => [['error' => 'access_denied', 'code' => null], OidcException::PROVIDER_ERROR],
            'no code' => [['code' => null], OidcException::NO_CODE],
            'oversized code' => [['code' => str_repeat('a', 5000)], OidcException::NO_CODE],
        ];
    }

    /**
     * @param  array<string, mixed>  $override
     */
    #[DataProvider('badCallbacks')]
    public function test_bad_callback_parameters_are_refused_without_a_token_request(array $override, string $reason): void
    {
        $started = $this->start();
        $this->goodProvider($started);

        $query = array_filter(array_merge($this->good($started), $override), static fn ($v): bool => $v !== null);
        $this->callbackWith($query, $started['cookie'])->assertStatus(400);

        $this->assertSame($reason, $this->handler->lastFailureReason());
        $this->assertSame([], $this->handler->completed);
        $this->assertCount(0, $this->oidcRequestsTo('/token'));
    }

    public function test_the_redirect_uri_is_never_taken_from_the_request(): void
    {
        $started = $this->start();
        $this->goodProvider($started);

        $this->callbackWith($this->good($started, ['redirect_uri' => 'https://evil.example.test/steal']), $started['cookie'], [
            'HTTP_HOST' => 'host.example.test',
            'HTTP_X_FORWARDED_HOST' => 'evil.example.test',
        ])->assertRedirect('/done');

        $this->assertSame('https://host.example.test/api/v1/oidc/callback', $this->oidcRequestsTo('/token')[0]->data()['redirect_uri']);
    }

    public function test_a_token_from_another_issuers_key_is_refused(): void
    {
        $started = $this->start();
        $this->goodProvider($started, [], $this->rsaKey('rsa-1'));

        $this->callbackWith($this->good($started), $started['cookie'])->assertStatus(400);

        $this->assertSame(OidcException::BAD_SIGNATURE, $this->handler->lastFailureReason());
        $this->assertSame([], $this->handler->completed);
    }

    public function test_an_id_token_with_the_wrong_nonce_is_refused(): void
    {
        $started = $this->start();
        $this->goodProvider($started, ['nonce' => 'nonce-of-another-flow']);

        $this->callbackWith($this->good($started), $started['cookie'])->assertStatus(400);

        $this->assertSame(OidcException::BAD_NONCE, $this->handler->lastFailureReason());
    }

    public function test_an_id_token_issued_by_another_issuer_is_refused(): void
    {
        $started = $this->start();
        $this->goodProvider($started, ['iss' => 'https://evil.example.test']);

        $this->callbackWith($this->good($started), $started['cookie'])->assertStatus(400);

        $this->assertSame(OidcException::BAD_ISSUER, $this->handler->lastFailureReason());
    }

    public function test_a_failing_token_endpoint_is_a_plain_refusal(): void
    {
        $started = $this->start();
        $this->oidcTokenResponder = null;

        $response = $this->callbackWith($this->good($started), $started['cookie']);

        $response->assertStatus(400);
        $response->assertSee('Sign-in did not work.');
        $this->assertSame(OidcException::TOKEN_EXCHANGE_FAILED, $this->handler->lastFailureReason());
    }

    public function test_max_age_requires_a_recent_auth_time(): void
    {
        $started = $this->start(maxAge: 300);
        $this->goodProvider($started, ['auth_time' => time() - 3600]);

        $this->callbackWith($this->good($started), $started['cookie'])->assertStatus(400);

        $this->assertSame(OidcException::AUTH_TOO_OLD, $this->handler->lastFailureReason());
    }

    public function test_a_provider_without_iss_support_may_omit_it(): void
    {
        $this->fakeProvider([$this->key], $this->discoveryDocument(['authorization_response_iss_parameter_supported' => false]));
        $started = $this->start();
        $this->goodProvider($started);

        $query = $this->good($started);
        unset($query['iss']);
        $this->callbackWith($query, $started['cookie'])->assertRedirect('/done');
    }

    public function test_a_provider_that_does_not_do_s256_is_refused_before_a_flow_exists(): void
    {
        $this->fakeProvider([$this->key], $this->discoveryDocument(['code_challenge_methods_supported' => ['plain']]));

        try {
            $this->start();
            $this->fail('Expected a refusal');
        } catch (OidcException $e) {
            $this->assertSame(OidcException::PKCE_UNSUPPORTED, $e->reason);
        }
        $this->assertSame(0, OidcFlow::query()->count());
    }

    public function test_a_client_authentication_the_provider_lacks_is_refused_before_a_flow_exists(): void
    {
        $this->fakeProvider([$this->key], $this->discoveryDocument(['token_endpoint_auth_methods_supported' => ['private_key_jwt']]));

        try {
            $this->start(new OidcClient('c', OidcClient::AUTH_BASIC));
            $this->fail('Expected a refusal');
        } catch (OidcException $e) {
            $this->assertSame(OidcException::CLIENT_AUTH_UNSUPPORTED, $e->reason);
        }
        $this->assertSame(0, OidcFlow::query()->count());
    }

    public function test_a_flow_for_a_purpose_with_no_handler_gets_a_plain_refusal(): void
    {
        $this->fakeProvider([$this->key]);
        $start = app(OidcRelyingParty::class)->begin('nobody', $this->oidcIssuer, new OidcClient($this->oidcClientId));
        parse_str((string) parse_url($start->url, PHP_URL_QUERY), $query);

        $response = $this->callbackWith(['code' => 'x', 'state' => $query['state'], 'iss' => $this->oidcIssuer], $start->cookie->getValue());

        $response->assertStatus(400);
        $response->assertJson(['code' => 'oidc_failed']);
        $this->assertStringContainsString(OidcFlowCookie::NAME.'=deleted', (string) $response->headers->get('Set-Cookie'));
    }

    public function test_the_layer_issues_no_session_of_its_own(): void
    {
        $started = $this->start();
        $this->goodProvider($started);

        $response = $this->callbackWith($this->good($started), $started['cookie']);

        $cookies = array_map(static fn ($c) => $c->getName(), $response->headers->getCookies());
        $this->assertSame([OidcFlowCookie::NAME], $cookies);
        $this->assertSame(0, ApiRefreshToken::query()->count());
    }
}
