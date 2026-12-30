<?php

declare(strict_types=1);

namespace Tests\Feature\Federation\Provider;

use App\Models\AppSetting;
use App\Models\FederationClient;
use App\Models\FederationGrant;
use App\Models\FederationRefreshToken;
use App\Services\Settings\SettingKeys;

final class AdminProviderApiTest extends ProviderTestCase
{
    private function admin(): static
    {
        return $this->withBearer($this->issueBearerTokenFor('alice'));
    }

    public function test_only_the_org_admin_reaches_the_provider_admin_api(): void
    {
        $paths = ['provider' => ['getJson', 'putJson'], 'clients' => ['getJson', 'postJson']];
        foreach ($paths as $path => $methods) {
            foreach ($methods as $method) {
                $this->flushHeaders();
                $this->{$method}('/api/v1/admin/federation/'.$path, [])->assertStatus(401);
                $this->withBearer($this->issueBearerTokenFor('bob'))->{$method}('/api/v1/admin/federation/'.$path, [])->assertStatus(403);
            }
        }
        $this->withBearer($this->issueBearerTokenFor('bob'))->deleteJson('/api/v1/admin/federation/clients/wgw_x')->assertStatus(403);
    }

    public function test_switch_is_off_by_default_and_the_list_is_empty(): void
    {
        $this->admin()->getJson('/api/v1/admin/federation/provider')->assertOk()
            ->assertJsonPath('enabled', false)
            ->assertJsonPath('allowedOrigins', [])
            ->assertJsonPath('issuer', $this->settings()->issuer());
    }

    public function test_admin_turns_the_switch_on_and_sets_origins(): void
    {
        $this->admin()->putJson('/api/v1/admin/federation/provider', ['enabled' => true, 'allowedOrigins' => ['https://Host.example/', 'https://work.example:8443', 'https://host.example']])
            ->assertOk()
            ->assertJsonPath('enabled', true)
            ->assertJsonPath('allowedOrigins', ['https://host.example', 'https://work.example:8443']);
        $this->assertTrue($this->settings()->isEnabled());
        $this->getJson('/.well-known/openid-configuration')->assertOk();

        $this->admin()->putJson('/api/v1/admin/federation/provider', ['enabled' => false])->assertOk()->assertJsonPath('enabled', false)
            ->assertJsonPath('allowedOrigins', ['https://host.example', 'https://work.example:8443']);
        $this->getJson('/.well-known/openid-configuration')->assertNotFound();
    }

    public function test_bad_origins_and_bodies_are_refused(): void
    {
        foreach (['http://host.example', 'https://host.example/path', 'https://user@host.example', 'host.example', 'ftp://host.example', 'https://host.example?x=1', 'https://', 'javascript:alert(1)', 123, ''] as $bad) {
            $this->admin()->putJson('/api/v1/admin/federation/provider', ['allowedOrigins' => [$bad]])->assertStatus(400);
        }
        $this->admin()->putJson('/api/v1/admin/federation/provider', ['allowedOrigins' => 'https://host.example'])->assertStatus(400);
        $this->admin()->putJson('/api/v1/admin/federation/provider', ['allowedOrigins' => array_fill(0, 101, 'https://host.example')])->assertStatus(400);
        $this->admin()->putJson('/api/v1/admin/federation/provider', ['enabled' => 'yes'])->assertStatus(400);
        $this->admin()->putJson('/api/v1/admin/federation/provider', [])->assertStatus(400);
        $this->assertSame([], $this->settings()->allowedOrigins());
        $this->assertFalse($this->settings()->isEnabled());
    }

    public function test_registering_a_public_client_returns_an_id_and_no_secret(): void
    {
        $body = $this->admin()->postJson('/api/v1/admin/federation/clients', [
            'name' => 'Nextcloud',
            'redirect_uris' => ['https://cloud.example/apps/user_oidc/code'],
            'backchannel_logout_uri' => 'https://cloud.example/apps/user_oidc/backchannel-logout/x',
        ])->assertCreated()->json();
        $this->assertMatchesRegularExpression('/^wgw_[0-9a-z]{26}$/', $body['client_id']);
        $this->assertFalse($body['confidential']);
        $this->assertArrayNotHasKey('client_secret', $body);
        $this->assertSame('https://cloud.example', $body['origin']);
    }

    public function test_confidential_client_secret_is_shown_once_and_stored_hashed(): void
    {
        $body = $this->admin()->postJson('/api/v1/admin/federation/clients', [
            'name' => 'Nextcloud', 'redirect_uris' => ['https://cloud.example/cb'], 'confidential' => true,
        ])->assertCreated()->json();
        $secret = (string) $body['client_secret'];
        $this->assertGreaterThanOrEqual(40, strlen($secret));
        $row = FederationClient::query()->findOrFail($body['client_id']);
        $this->assertSame(hash('sha256', $secret), $row->secret_hash);
        $this->assertStringNotContainsString($secret, json_encode($row->getAttributes(), JSON_THROW_ON_ERROR));

        $list = $this->admin()->getJson('/api/v1/admin/federation/clients')->assertOk();
        $this->assertStringNotContainsString($secret, (string) $list->getContent());
        $this->assertStringNotContainsString('secret_hash', (string) $list->getContent());
        $list->assertJsonPath('list.0.confidential', true)->assertJsonMissingPath('clients')->assertJsonMissingPath('list.0.created_at');
    }

    public function test_client_registration_rejects_unsafe_uris(): void
    {
        $base = ['name' => 'X', 'redirect_uris' => ['https://cloud.example/cb']];
        foreach ([
            ['redirect_uris' => ['http://cloud.example/cb']],
            ['redirect_uris' => ['https://cloud.example/cb', 'https://other.example/cb']],
            ['redirect_uris' => ['https://cloud.example/cb#x']],
            ['redirect_uris' => ['javascript:alert(1)']],
            ['redirect_uris' => []],
            ['redirect_uris' => 'https://cloud.example/cb'],
            ['redirect_uris' => ['https://cloud.example\\@evil.example/cb']],
            ['backchannel_logout_uri' => 'https://evil.example/logout'],
            ['post_logout_redirect_uris' => ['https://evil.example/out']],
            ['name' => ''],
            ['name' => str_repeat('n', 256)],
        ] as $override) {
            $this->admin()->postJson('/api/v1/admin/federation/clients', array_merge($base, $override))->assertStatus(400);
        }
        $this->assertSame(0, FederationClient::query()->count());
    }

    public function test_loopback_http_is_allowed_in_tests_only(): void
    {
        $this->assertTrue(app()->environment('testing'));
        $this->admin()->postJson('/api/v1/admin/federation/clients', ['name' => 'Local', 'redirect_uris' => ['http://127.0.0.1:8080/cb']])->assertCreated();
        $this->admin()->postJson('/api/v1/admin/federation/clients', ['name' => 'Lan', 'redirect_uris' => ['http://192.168.1.5/cb']])->assertStatus(400);
    }

    public function test_deleting_a_client_revokes_its_grants_and_refresh_tokens(): void
    {
        $this->enableProvider();
        $clientId = $this->manualClient()['client_id'];
        $pkce = $this->pkce();
        $code = $this->obtainCode($clientId, $pkce['challenge']);
        $refresh = (string) $this->postJson('/oidc/token', $this->tokenForm($clientId, $code, $pkce['verifier']))->assertOk()->json('refresh_token');

        $this->admin()->deleteJson('/api/v1/admin/federation/clients/'.$clientId)->assertNoContent();
        $this->assertSame(0, FederationClient::query()->count());
        $this->assertNotNull(FederationGrant::query()->firstOrFail()->revoked_at);
        $this->assertSame(0, FederationRefreshToken::query()->whereNull('revoked_at')->count());
        $this->postJson('/oidc/token', ['grant_type' => 'refresh_token', 'client_id' => $clientId, 'refresh_token' => $refresh])->assertStatus(401);
        $this->admin()->deleteJson('/api/v1/admin/federation/clients/'.$clientId)->assertStatus(404);
    }

    public function test_the_provider_settings_are_not_exposed_by_the_generic_settings_api(): void
    {
        $this->settings()->secret();
        $this->assertNotContains('federation_secret', SettingKeys::all());
        $this->assertNotContains('federation_provider_enabled', SettingKeys::all());
        $state = $this->admin()->getJson('/api/v1/admin/state')->assertOk();
        $this->assertStringNotContainsString((string) AppSetting::getValue('federation_secret'), (string) $state->getContent());
    }

    public function test_admin_sets_origins_under_the_camel_case_name(): void
    {
        $this->admin()->putJson('/api/v1/admin/federation/provider', ['enabled' => true, 'allowedOrigins' => ['https://Host.example/']])
            ->assertOk()
            ->assertJsonPath('allowedOrigins', ['https://host.example'])
            ->assertJsonMissingPath('allowed_origins');
        // The old snake_case name is no longer read.
        $this->admin()->putJson('/api/v1/admin/federation/provider', ['allowed_origins' => ['https://other.example']])->assertStatus(400);
    }
}
