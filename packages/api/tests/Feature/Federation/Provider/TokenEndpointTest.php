<?php

declare(strict_types=1);

namespace Tests\Feature\Federation\Provider;

use App\Models\AppSetting;
use App\Models\FederationAuthCode;
use App\Models\FederationGrant;
use App\Models\FederationRefreshToken;
use App\Models\User;
use App\Services\Auth\JwtConfigService;
use Lcobucci\JWT\Configuration;
use Lcobucci\JWT\Signer\Key\InMemory;
use Lcobucci\JWT\Signer\Rsa\Sha256;
use Lcobucci\JWT\Token\Plain;

final class TokenEndpointTest extends ProviderTestCase
{
    private string $publicId = '';

    private string $secretId = '';

    private string $secret = '';

    protected function setUp(): void
    {
        parent::setUp();
        $this->enableProvider();
        $this->publicId = $this->manualClient()['client_id'];
        $confidential = $this->manualClient(true);
        $this->secretId = $confidential['client_id'];
        $this->secret = (string) $confidential['secret'];
    }

    /** @return array<string, mixed> */
    private function claimsOf(string $jwt): array
    {
        $cfg = app(JwtConfigService::class)->signingConfig();
        $this->assertNotNull($cfg);
        $parsed = Configuration::forSymmetricSigner(new Sha256, InMemory::plainText($cfg['publicKey']))->parser()->parse($jwt);
        $this->assertInstanceOf(Plain::class, $parsed);
        $out = $parsed->claims()->all();
        $out['__kid'] = $parsed->headers()->get('kid');

        return $out;
    }

    public function test_code_exchange_returns_an_id_token_with_exactly_the_specified_claims(): void
    {
        $pkce = $this->pkce();
        $code = $this->obtainCode($this->publicId, $pkce['challenge']);
        $response = $this->postJson('/oidc/token', $this->tokenForm($this->publicId, $code, $pkce['verifier']));
        $response->assertOk()
            ->assertHeader('Cache-Control', 'no-store, private')
            ->assertJsonPath('token_type', 'Bearer');
        $this->assertNotEmpty($response->json('refresh_token'));
        $claims = $this->claimsOf((string) $response->json('id_token'));

        $this->assertSame($this->settings()->issuer(), $claims['iss']);
        $this->assertSame([$this->publicId], $claims['aud']);
        $this->assertSame('bob', $claims['preferred_username']);
        $this->assertSame('nonce-1', $claims['nonce']);
        $this->assertSame(['pwd'], $claims['amr']);
        $this->assertEqualsWithDelta(time(), $claims['auth_time'], 5);
        $this->assertNotEmpty($claims['sid']);
        $this->assertNotEmpty($claims['name']);
        $this->assertNotEmpty($claims['sub']);
        $this->assertNotSame('bob', $claims['sub']);
        $this->assertSame(
            ['amr', 'aud', 'auth_time', 'exp', 'iat', 'iss', 'name', 'nbf', 'nonce', 'preferred_username', 'sid', 'sub'],
            $this->sorted(array_diff(array_keys($claims), ['__kid'])),
        );
        $this->assertArrayNotHasKey('role', $claims);
        $this->assertArrayNotHasKey('email', $claims);
        $this->assertArrayNotHasKey('jti', $claims);
        $this->assertNotSame('', (string) $claims['__kid']);
    }

    /** @param  array<int, string>  $a @return list<string> */
    private function sorted(array $a): array
    {
        $a = array_values($a);
        sort($a);

        return $a;
    }

    public function test_sub_is_pairwise_stable_and_not_the_username(): void
    {
        $subs = [];
        foreach ([$this->publicId, $this->secretId] as $clientId) {
            $pkce = $this->pkce();
            $code = $this->obtainCode($clientId, $pkce['challenge'], 'openid');
            $form = $this->tokenForm($clientId, $code, $pkce['verifier']);
            $headers = $clientId === $this->secretId ? ['Authorization' => 'Basic '.base64_encode($clientId.':'.$this->secret)] : [];
            $subs[$clientId] = $this->claimsOf((string) $this->postJson('/oidc/token', $form, $headers)->assertOk()->json('id_token'))['sub'];
        }
        $this->assertNotSame($subs[$this->publicId], $subs[$this->secretId]);

        $pkce = $this->pkce();
        $code = $this->obtainCode($this->publicId, $pkce['challenge'], 'openid');
        $again = $this->claimsOf((string) $this->postJson('/oidc/token', $this->tokenForm($this->publicId, $code, $pkce['verifier']))->json('id_token'))['sub'];
        $this->assertSame($subs[$this->publicId], $again);
    }

    public function test_federation_uid_is_created_lazily_and_never_changes(): void
    {
        $this->assertNull(User::query()->where('username', 'bob')->value('federation_uid'));
        $pkce = $this->pkce();
        $code = $this->obtainCode($this->publicId, $pkce['challenge'], 'openid');
        $this->postJson('/oidc/token', $this->tokenForm($this->publicId, $code, $pkce['verifier']))->assertOk();
        $uid = (string) User::query()->where('username', 'bob')->value('federation_uid');
        $this->assertMatchesRegularExpression('/^[0-9A-HJKMNP-TV-Z]{26}$/', $uid);
        $this->assertNull(User::query()->where('username', 'carol')->value('federation_uid'));

        $pkce = $this->pkce();
        $code = $this->obtainCode($this->publicId, $pkce['challenge'], 'openid');
        $this->postJson('/oidc/token', $this->tokenForm($this->publicId, $code, $pkce['verifier']))->assertOk();
        $this->assertSame($uid, (string) User::query()->where('username', 'bob')->value('federation_uid'));
    }

    public function test_a_recycled_username_does_not_inherit_the_subject(): void
    {
        $pkce = $this->pkce();
        $code = $this->obtainCode($this->publicId, $pkce['challenge'], 'openid');
        $first = $this->claimsOf((string) $this->postJson('/oidc/token', $this->tokenForm($this->publicId, $code, $pkce['verifier']))->json('id_token'))['sub'];

        FederationGrant::query()->delete();
        User::query()->where('username', 'bob')->update(['federation_uid' => null]);
        $pkce = $this->pkce();
        $code = $this->obtainCode($this->publicId, $pkce['challenge'], 'openid');
        $second = $this->claimsOf((string) $this->postJson('/oidc/token', $this->tokenForm($this->publicId, $code, $pkce['verifier']))->json('id_token'))['sub'];
        $this->assertNotSame($first, $second);
    }

    public function test_federation_secret_is_generated_once_in_settings(): void
    {
        $this->assertNull(AppSetting::getValue('federation_secret'));
        $a = $this->settings()->secret();
        $b = $this->settings()->secret();
        $this->assertSame($a, $b);
        $this->assertGreaterThanOrEqual(32, strlen($a));
        $this->assertSame($a, AppSetting::getValue('federation_secret'));
    }

    // --- bypass attempts ---

    public function test_wrong_verifier_is_refused(): void
    {
        $pkce = $this->pkce();
        $code = $this->obtainCode($this->publicId, $pkce['challenge']);
        $this->postJson('/oidc/token', $this->tokenForm($this->publicId, $code, $this->pkce()['verifier']))
            ->assertStatus(400)->assertJsonPath('error', 'invalid_grant');
        $this->postJson('/oidc/token', $this->tokenForm($this->publicId, $code, 'short'))->assertStatus(400);
        $form = $this->tokenForm($this->publicId, $code, $pkce['verifier']);
        unset($form['code_verifier']);
        $this->postJson('/oidc/token', $form)->assertStatus(400)->assertJsonPath('error', 'invalid_request');
        // A failed attempt does not burn the code for its owner.
        $this->postJson('/oidc/token', $this->tokenForm($this->publicId, $code, $pkce['verifier']))->assertOk();
    }

    public function test_replayed_code_is_refused_and_ends_the_refresh_tokens_it_started(): void
    {
        $pkce = $this->pkce();
        $code = $this->obtainCode($this->publicId, $pkce['challenge']);
        $form = $this->tokenForm($this->publicId, $code, $pkce['verifier']);
        $first = $this->postJson('/oidc/token', $form)->assertOk();
        $refresh = (string) $first->json('refresh_token');

        $this->postJson('/oidc/token', $form)->assertStatus(400)->assertJsonPath('error', 'invalid_grant');
        $this->postJson('/oidc/token', ['grant_type' => 'refresh_token', 'client_id' => $this->publicId, 'refresh_token' => $refresh])
            ->assertStatus(400)->assertJsonPath('error', 'invalid_grant');
    }

    public function test_wrong_redirect_uri_or_client_at_the_token_endpoint_is_refused(): void
    {
        $pkce = $this->pkce();
        $code = $this->obtainCode($this->publicId, $pkce['challenge']);
        $this->postJson('/oidc/token', $this->tokenForm($this->publicId, $code, $pkce['verifier'], ['redirect_uri' => 'https://evil.example/cb']))
            ->assertStatus(400)->assertJsonPath('error', 'invalid_grant');

        $other = $this->manualClient(false, 'https://other.example/cb')['client_id'];
        $this->postJson('/oidc/token', $this->tokenForm($other, $code, $pkce['verifier']))->assertStatus(400)->assertJsonPath('error', 'invalid_grant');
        $this->postJson('/oidc/token', $this->tokenForm($this->publicId, $code, $pkce['verifier']))->assertOk();
    }

    public function test_expired_code_is_refused(): void
    {
        $pkce = $this->pkce();
        $code = $this->obtainCode($this->publicId, $pkce['challenge']);
        $this->travel(2)->minutes();
        $this->postJson('/oidc/token', $this->tokenForm($this->publicId, $code, $pkce['verifier']))->assertStatus(400)->assertJsonPath('error', 'invalid_grant');
    }

    public function test_code_of_a_revoked_grant_or_a_disabled_person_is_refused(): void
    {
        $pkce = $this->pkce();
        $code = $this->obtainCode($this->publicId, $pkce['challenge']);
        FederationGrant::query()->update(['revoked_at' => now()]);
        $this->postJson('/oidc/token', $this->tokenForm($this->publicId, $code, $pkce['verifier']))->assertStatus(400);

        FederationGrant::query()->delete();
        $pkce = $this->pkce();
        $code = $this->obtainCode($this->publicId, $pkce['challenge']);
        User::query()->where('username', 'bob')->update(['enabled' => false]);
        $this->postJson('/oidc/token', $this->tokenForm($this->publicId, $code, $pkce['verifier']))->assertStatus(400);
    }

    public function test_unknown_code_and_garbage_input_are_refused(): void
    {
        $this->postJson('/oidc/token', $this->tokenForm($this->publicId, 'nope', $this->pkce()['verifier']))->assertStatus(400);
        $this->postJson('/oidc/token', ['grant_type' => 'password', 'client_id' => $this->publicId])->assertStatus(400)
            ->assertJsonPath('error', 'unsupported_grant_type');
        $this->postJson('/oidc/token', ['grant_type' => ['x'], 'client_id' => $this->publicId])->assertStatus(400);
        $this->postJson('/oidc/token', ['grant_type' => 'authorization_code', 'client_id' => ['a']])->assertStatus(400);
        $this->postJson('/oidc/token', ['grant_type' => 'authorization_code'])->assertStatus(401)->assertJsonPath('error', 'invalid_client');
        $this->postJson('/oidc/token', ['grant_type' => 'authorization_code', 'client_id' => 'wgw_nope'])->assertStatus(401);
    }

    // --- client authentication ---

    public function test_confidential_client_needs_its_secret_by_basic_or_post(): void
    {
        $pkce = $this->pkce();
        $code = $this->obtainCode($this->secretId, $pkce['challenge']);
        $form = $this->tokenForm($this->secretId, $code, $pkce['verifier']);

        $this->postJson('/oidc/token', $form)->assertStatus(401)->assertJsonPath('error', 'invalid_client');
        $this->postJson('/oidc/token', $form + ['client_secret' => 'wrong'])->assertStatus(401);
        $this->postJson('/oidc/token', $form, ['Authorization' => 'Basic '.base64_encode($this->secretId.':wrong')])
            ->assertStatus(401)->assertHeader('WWW-Authenticate');
        $this->postJson('/oidc/token', $form, ['Authorization' => 'Basic '.base64_encode('wgw_other:'.$this->secret)])->assertStatus(401);
        // Both methods at once is a protocol error.
        $this->postJson('/oidc/token', $form + ['client_secret' => $this->secret], ['Authorization' => 'Basic '.base64_encode($this->secretId.':'.$this->secret)])
            ->assertStatus(400);

        $this->postJson('/oidc/token', $form + ['client_secret' => $this->secret])->assertOk();
    }

    public function test_basic_authentication_works_and_secret_is_stored_hashed(): void
    {
        $this->assertSame(hash('sha256', $this->secret), $this->clientRow($this->secretId)->secret_hash);
        $this->assertNotSame($this->secret, $this->clientRow($this->secretId)->secret_hash);

        $pkce = $this->pkce();
        $code = $this->obtainCode($this->secretId, $pkce['challenge']);
        $this->postJson('/oidc/token', $this->tokenForm($this->secretId, $code, $pkce['verifier']), ['Authorization' => 'Basic '.base64_encode(urlencode($this->secretId).':'.urlencode($this->secret))])->assertOk();
    }

    public function test_public_client_sending_a_secret_is_refused(): void
    {
        $pkce = $this->pkce();
        $code = $this->obtainCode($this->publicId, $pkce['challenge']);
        $this->postJson('/oidc/token', $this->tokenForm($this->publicId, $code, $pkce['verifier'], ['client_secret' => 'x']))->assertStatus(401);
        $this->postJson('/oidc/token', $this->tokenForm($this->publicId, $code, $pkce['verifier'], ['client_secret' => '']))->assertOk();
    }

    public function test_token_endpoint_sends_no_cross_origin_headers_and_ignores_query_secrets(): void
    {
        $pkce = $this->pkce();
        $code = $this->obtainCode($this->secretId, $pkce['challenge']);
        $response = $this->withHeader('Origin', 'https://evil.example')
            ->postJson('/oidc/token?client_secret='.$this->secret, $this->tokenForm($this->secretId, $code, $pkce['verifier']));
        $response->assertStatus(401);
        $this->assertNull($response->headers->get('Access-Control-Allow-Origin'));
    }

    // --- refresh ---

    private function startOffline(): string
    {
        $pkce = $this->pkce();
        $code = $this->obtainCode($this->publicId, $pkce['challenge']);

        return (string) $this->postJson('/oidc/token', $this->tokenForm($this->publicId, $code, $pkce['verifier']))->assertOk()->json('refresh_token');
    }

    /** @return array<string, string> */
    private function refreshForm(string $token): array
    {
        return ['grant_type' => 'refresh_token', 'client_id' => $this->publicId, 'refresh_token' => $token];
    }

    public function test_no_refresh_token_without_offline_access(): void
    {
        $pkce = $this->pkce();
        $code = $this->obtainCode($this->publicId, $pkce['challenge'], 'openid');
        $this->postJson('/oidc/token', $this->tokenForm($this->publicId, $code, $pkce['verifier']))->assertOk()->assertJsonMissingPath('refresh_token');
    }

    public function test_refresh_tokens_are_hashed_and_rotate(): void
    {
        $first = $this->startOffline();
        $this->assertSame(0, FederationRefreshToken::query()->where('token_hash', $first)->count());
        $this->assertSame(1, FederationRefreshToken::query()->where('token_hash', hash('sha256', $first))->count());

        $response = $this->postJson('/oidc/token', $this->refreshForm($first))->assertOk();
        $second = (string) $response->json('refresh_token');
        $this->assertNotSame($first, $second);
        $claims = $this->claimsOf((string) $response->json('id_token'));
        $this->assertArrayNotHasKey('nonce', $claims);
        $this->assertSame('bob', $claims['preferred_username']);
    }

    public function test_previous_token_stays_valid_until_the_new_one_is_first_presented(): void
    {
        $first = $this->startOffline();
        $second = (string) $this->postJson('/oidc/token', $this->refreshForm($first))->assertOk()->json('refresh_token');
        // The response with $second was lost: $first can be tried again.
        $third = (string) $this->postJson('/oidc/token', $this->refreshForm($first))->assertOk()->json('refresh_token');
        $this->assertNotSame($second, $third);
        // Presenting the newest makes everything older dead, and reuse of it ends the grant.
        $this->postJson('/oidc/token', $this->refreshForm($third))->assertOk();
        $this->assertNull(FederationGrant::query()->first()?->revoked_at);
        $this->postJson('/oidc/token', $this->refreshForm($first))->assertStatus(400);
        $this->assertNotNull(FederationGrant::query()->first()?->revoked_at);
    }

    public function test_two_holders_alternating_on_the_chain_end_the_grant(): void
    {
        $first = $this->startOffline();
        $second = (string) $this->postJson('/oidc/token', $this->refreshForm($first))->assertOk()->json('refresh_token');
        $third = (string) $this->postJson('/oidc/token', $this->refreshForm($first))->assertOk()->json('refresh_token');

        // $second was replaced by the retry: presenting it is reuse.
        $this->postJson('/oidc/token', $this->refreshForm($second))->assertStatus(400)->assertJsonPath('error', 'invalid_grant');
        $this->assertNotNull(FederationGrant::query()->first()?->revoked_at);
        $this->postJson('/oidc/token', $this->refreshForm($third))->assertStatus(400);
    }

    public function test_reuse_of_an_older_token_revokes_the_whole_grant(): void
    {
        $first = $this->startOffline();
        $second = (string) $this->postJson('/oidc/token', $this->refreshForm($first))->assertOk()->json('refresh_token');
        $third = (string) $this->postJson('/oidc/token', $this->refreshForm($second))->assertOk()->json('refresh_token');

        $this->postJson('/oidc/token', $this->refreshForm($first))->assertStatus(400)->assertJsonPath('error', 'invalid_grant');
        $this->assertNotNull(FederationGrant::query()->first()?->revoked_at);
        // The newest token died with the grant.
        $this->postJson('/oidc/token', $this->refreshForm($third))->assertStatus(400);
    }

    public function test_refresh_is_refused_for_a_revoked_grant_a_gone_person_another_client_and_after_expiry(): void
    {
        $token = $this->startOffline();
        $other = $this->manualClient(false, 'https://other.example/cb')['client_id'];
        $this->postJson('/oidc/token', ['grant_type' => 'refresh_token', 'client_id' => $other, 'refresh_token' => $token])->assertStatus(400);

        $this->travel(31)->days();
        $this->postJson('/oidc/token', $this->refreshForm($token))->assertStatus(400);
        $this->travelBack();

        $token = $this->startOffline();
        User::query()->where('username', 'bob')->delete();
        $this->postJson('/oidc/token', $this->refreshForm($token))->assertStatus(400)->assertJsonPath('error', 'invalid_grant');
        $this->assertNotNull(FederationGrant::query()->latest('created_at')->first()?->revoked_at);
    }

    public function test_a_second_offline_sign_in_ends_the_old_chain(): void
    {
        $old = $this->startOffline();
        $this->startOffline();
        $this->postJson('/oidc/token', $this->refreshForm($old))->assertStatus(400);
    }

    public function test_auth_codes_are_stored_hashed(): void
    {
        $pkce = $this->pkce();
        $code = $this->obtainCode($this->publicId, $pkce['challenge']);
        $this->assertSame(0, FederationAuthCode::query()->where('code_hash', $code)->count());
        $this->assertSame(1, FederationAuthCode::query()->where('code_hash', hash('sha256', $code))->count());
    }
}
