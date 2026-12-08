<?php

declare(strict_types=1);

namespace Tests\Feature\Federation\Provider;

use App\Models\FederationClient;
use App\Models\User;
use App\Services\Federation\Provider\ManualClients;
use App\Services\Federation\Provider\ProviderSettings;
use App\Services\Settings\SettingKeys;
use Tests\Support\AdminTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Home workspace as identity provider: fixtures. `alice` is the org admin,
 * `bob` and `carol` are people (password `secret`).
 */
abstract class ProviderTestCase extends WgwDatabaseTestCase
{
    use AdminTestFixtures;

    protected const REDIRECT = 'https://host.example/federation/callback';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAdminFixtures();
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    protected function enableProvider(): void
    {
        $this->setAppSetting(SettingKeys::FEDERATION_PROVIDER_ENABLED, true);
    }

    /**
     * @return array{client_id: string, secret: string|null}
     */
    protected function manualClient(bool $confidential = false, string $redirect = self::REDIRECT): array
    {
        $origin = (string) parse_url($redirect, PHP_URL_SCHEME).'://'.(string) parse_url($redirect, PHP_URL_HOST);
        $body = app(ManualClients::class)->create([
            'name' => 'Host workspace',
            'redirect_uris' => [$redirect],
            'post_logout_redirect_uris' => [$origin.'/signed-out'],
            'backchannel_logout_uri' => $origin.'/federation/logout',
            'confidential' => $confidential,
        ]);

        return ['client_id' => (string) $body['client_id'], 'secret' => $body['client_secret'] ?? null];
    }

    /**
     * @return array{verifier: string, challenge: string}
     */
    protected function pkce(): array
    {
        $verifier = rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
        $challenge = rtrim(strtr(base64_encode(hash('sha256', $verifier, true)), '+/', '-_'), '=');

        return ['verifier' => $verifier, 'challenge' => $challenge];
    }

    /**
     * @param  array<string, string>  $overrides
     * @return array<string, string>
     */
    protected function authorizeQuery(string $clientId, string $challenge, array $overrides = []): array
    {
        return array_merge([
            'response_type' => 'code',
            'client_id' => $clientId,
            'redirect_uri' => self::REDIRECT,
            'scope' => 'openid offline_access',
            'state' => 'st-1',
            'nonce' => 'nonce-1',
            'code_challenge' => $challenge,
            'code_challenge_method' => 'S256',
        ], $overrides);
    }

    protected function signedIn(string $username = 'bob', ?int $authTime = null): static
    {
        $user = User::query()->where('username', $username)->firstOrFail();
        $this->actingAs($user, 'web');

        return $this->withSession([
            'wgw_auth_time' => $authTime ?? time(),
            'wgw_auth_amr' => ['pwd'],
        ]);
    }

    /**
     * Runs authorize + consent for `bob` and returns the authorization code.
     */
    protected function obtainCode(string $clientId, string $challenge, string $scope = 'openid offline_access', string $username = 'bob'): string
    {
        $response = $this->signedIn($username)->get('/oidc/authorize?'.http_build_query($this->authorizeQuery($clientId, $challenge, ['scope' => $scope])));
        $location = (string) $response->headers->get('Location');
        if (parse_url($location, PHP_URL_PATH) === '/federation/consent') {
            parse_str((string) parse_url($location, PHP_URL_QUERY), $q);
            $decide = $this->signedIn($username)->postJson('/oidc/consent', ['request' => $q['request'], 'decision' => 'allow']);
            $decide->assertOk();
            $location = (string) $decide->json('redirect');
        }
        parse_str((string) parse_url($location, PHP_URL_QUERY), $out);
        $this->assertArrayHasKey('code', $out, 'Expected a code in '.$location);

        return (string) $out['code'];
    }

    /**
     * @return array<string, mixed>
     */
    protected function tokenForm(string $clientId, string $code, string $verifier, array $extra = []): array
    {
        return array_merge([
            'grant_type' => 'authorization_code',
            'client_id' => $clientId,
            'code' => $code,
            'redirect_uri' => self::REDIRECT,
            'code_verifier' => $verifier,
        ], $extra);
    }

    protected function clientRow(string $clientId): FederationClient
    {
        return FederationClient::query()->findOrFail($clientId);
    }

    protected function settings(): ProviderSettings
    {
        return app(ProviderSettings::class);
    }
}
