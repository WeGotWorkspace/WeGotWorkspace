<?php

declare(strict_types=1);

namespace Tests\Feature\Federation\Provider;

use App\Models\AppSetting;
use App\Models\FederationClient;
use App\Models\FederationGrant;
use App\Models\FederationRefreshToken;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Settings\SettingKeys;
use Tests\Support\InteractsWithAdminJmap;

/**
 * The provider switch and the manual clients, over urn:wgw:jmap:admin (#3232).
 */
final class AdminProviderApiTest extends ProviderTestCase
{
    use InteractsWithAdminJmap;

    private const PROVIDER = 'FederationProvider';

    private const CLIENT = 'FederationClient';

    private function admin(): string
    {
        return $this->issueBearerTokenFor('alice');
    }

    /** @return array<string, mixed> */
    private function provider(): array
    {
        return $this->adminList($this->admin(), self::PROVIDER)[0];
    }

    public function test_only_the_org_admin_reaches_the_provider_and_its_clients(): void
    {
        $member = $this->issueBearerTokenFor('bob');
        $this->assertArrayNotHasKey(JmapCapabilities::ADMIN, (array) $this->withBearer($member)->getJson('/api/v1/jmap/session')->json('capabilities'));
        foreach ([
            ['FederationProvider/get', ['accountId' => 'bob', 'ids' => null]],
            ['FederationProvider/set', ['accountId' => 'bob', 'update' => ['singleton' => ['enabled' => true]]]],
            ['FederationClient/get', ['accountId' => 'bob', 'ids' => null]],
            ['FederationClient/set', ['accountId' => 'bob', 'create' => ['n' => ['name' => 'X', 'redirectUris' => ['https://cloud.example/cb']]]]],
            ['FederationClient/set', ['accountId' => 'bob', 'destroy' => ['wgw_x']]],
        ] as [$method, $args]) {
            $this->flushHeaders();
            $this->postJson('/api/v1/jmap', ['using' => [JmapCapabilities::CORE, JmapCapabilities::ADMIN], 'methodCalls' => [[$method, $args, 'c0']]])->assertStatus(401);
            $this->adminJmap($member, [[$method, $args, 'c0']])->assertStatus(400)
                ->assertJson(['type' => 'urn:ietf:params:jmap:error:unknownCapability']);
        }
        // Another admin's account is not this one.
        $this->adminJmap($this->admin(), [['FederationProvider/get', ['accountId' => 'bob', 'ids' => null], 'c0']])
            ->assertOk()->assertJsonPath('methodResponses.0.1.type', 'accountNotFound');
        $this->assertFalse($this->settings()->isEnabled());
        $this->assertSame(0, FederationClient::query()->count());
    }

    public function test_switch_is_off_by_default_and_the_list_is_empty(): void
    {
        $this->assertSame(['id' => 'singleton', 'enabled' => false, 'allowedOrigins' => [], 'issuer' => $this->settings()->issuer()], $this->provider());
    }

    public function test_admin_turns_the_switch_on_and_sets_origins(): void
    {
        $state = (string) $this->adminCall($this->admin(), 'FederationProvider/get', ['ids' => []])['state'];
        $changed = $this->adminUpdate($this->admin(), self::PROVIDER, 'singleton', ['enabled' => true, 'allowedOrigins' => ['https://Host.example/', 'https://work.example:8443', 'https://host.example']]);
        $this->assertSame(['allowedOrigins' => ['https://host.example', 'https://work.example:8443']], $changed, 'the stored list, as it differs from the one sent');
        $this->assertSame([true, ['https://host.example', 'https://work.example:8443']], [$this->provider()['enabled'], $this->provider()['allowedOrigins']]);
        $this->assertTrue($this->settings()->isEnabled());
        $this->assertSame(['singleton'], $this->adminCall($this->admin(), 'FederationProvider/changes', ['sinceState' => $state])['updated']);
        $this->getJson('/.well-known/openid-configuration')->assertOk();

        $this->assertNull($this->adminUpdate($this->admin(), self::PROVIDER, 'singleton', ['enabled' => false]));
        $this->assertSame([false, ['https://host.example', 'https://work.example:8443']], [$this->provider()['enabled'], $this->provider()['allowedOrigins']]);
        $this->getJson('/.well-known/openid-configuration')->assertNotFound();
    }

    public function test_bad_origins_and_patches_are_refused(): void
    {
        $refused = fn (array $patch): array => $this->adminUpdateRefused($this->admin(), self::PROVIDER, 'singleton', $patch);
        foreach (['http://host.example', 'https://host.example/path', 'https://user@host.example', 'host.example', 'ftp://host.example', 'https://host.example?x=1', 'https://', 'javascript:alert(1)', 123, ''] as $bad) {
            $this->assertSame(['allowedOrigins'], $refused(['allowedOrigins' => [$bad]])['properties']);
        }
        $this->assertSame('invalidProperties', $refused(['allowedOrigins' => 'https://host.example'])['type']);
        $this->assertSame('invalidProperties', $refused(['allowedOrigins' => array_fill(0, 101, 'https://host.example')])['type']);
        $this->assertSame(['enabled'], $refused(['enabled' => 'yes'])['properties']);
        $this->assertSame(['issuer'], $refused(['issuer' => 'https://evil.example'])['properties']);
        $this->assertSame('invalidProperties', $refused(['enabled' => true, 'allowedOrigins' => ['http://host.example']])['type']);
        $this->assertSame('notFound', $this->adminUpdateRefused($this->admin(), self::PROVIDER, 'other', ['enabled' => true])['type']);
        $this->assertSame('singleton', $this->adminCreateRefused($this->admin(), self::PROVIDER, ['enabled' => true])['type']);
        $this->assertSame('singleton', $this->adminDestroyRefused($this->admin(), self::PROVIDER, 'singleton')['type']);
        $this->assertSame([], $this->settings()->allowedOrigins());
        $this->assertFalse($this->settings()->isEnabled());
    }

    public function test_registering_a_public_client_returns_an_id_and_no_secret(): void
    {
        $body = $this->adminCreate($this->admin(), self::CLIENT, [
            'name' => 'Nextcloud',
            'redirectUris' => ['https://cloud.example/apps/user_oidc/code'],
            'backchannelLogoutUri' => 'https://cloud.example/apps/user_oidc/backchannel-logout/x',
        ]);
        $this->assertMatchesRegularExpression('/^wgw_[0-9a-z]{26}$/', $body['id']);
        $this->assertFalse($body['confidential']);
        $this->assertArrayNotHasKey('clientSecret', $body);
        $this->assertSame('https://cloud.example', $body['origin']);
        $this->assertSame([$body['id']], $this->adminCall($this->admin(), 'FederationClient/query')['ids']);
    }

    public function test_the_answer_carrying_the_client_secret_is_not_cached(): void
    {
        $response = $this->withBearer($this->admin())->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::ADMIN],
            'methodCalls' => [[self::CLIENT.'/set', ['accountId' => 'alice', 'create' => ['n' => [
                'name' => 'Nextcloud', 'redirectUris' => ['https://cloud.example/cb'], 'confidential' => true,
            ]]], 'c']],
        ])->assertOk();

        $this->assertNotEmpty($response->json('methodResponses.0.1.created.n.clientSecret'));
        $this->assertStringContainsString('no-store', (string) $response->headers->get('Cache-Control'));
    }

    public function test_confidential_client_secret_is_shown_once_and_stored_hashed(): void
    {
        $body = $this->adminCreate($this->admin(), self::CLIENT, [
            'name' => 'Nextcloud', 'redirectUris' => ['https://cloud.example/cb'], 'confidential' => true,
        ]);
        $secret = (string) $body['clientSecret'];
        $this->assertGreaterThanOrEqual(40, strlen($secret));
        $row = FederationClient::query()->findOrFail($body['id']);
        $this->assertSame(hash('sha256', $secret), $row->secret_hash);
        $this->assertStringNotContainsString($secret, json_encode($row->getAttributes(), JSON_THROW_ON_ERROR));

        $list = $this->adminList($this->admin(), self::CLIENT);
        $this->assertStringNotContainsString($secret, (string) json_encode($list));
        $this->assertStringNotContainsString('secret', (string) json_encode(array_keys($list[0])));
        $this->assertTrue($list[0]['confidential']);
    }

    public function test_client_registration_rejects_unsafe_uris(): void
    {
        $base = ['name' => 'X', 'redirectUris' => ['https://cloud.example/cb']];
        foreach ([
            ['redirectUris' => ['http://cloud.example/cb']],
            ['redirectUris' => ['https://cloud.example/cb', 'https://other.example/cb']],
            ['redirectUris' => ['https://cloud.example/cb#x']],
            ['redirectUris' => ['javascript:alert(1)']],
            ['redirectUris' => []],
            ['redirectUris' => 'https://cloud.example/cb'],
            ['redirectUris' => ['https://cloud.example\\@evil.example/cb']],
            ['backchannelLogoutUri' => 'https://evil.example/logout'],
            ['postLogoutRedirectUris' => ['https://evil.example/out']],
            ['name' => ''],
            ['name' => str_repeat('n', 256)],
            ['clientSecret' => 'mine'],
        ] as $override) {
            $this->assertSame('invalidProperties', $this->adminCreateRefused($this->admin(), self::CLIENT, array_merge($base, $override))['type'], (string) json_encode($override));
        }
        $this->assertSame(0, FederationClient::query()->count());
    }

    public function test_loopback_http_is_allowed_in_tests_only(): void
    {
        $this->assertTrue(app()->environment('testing'));
        $this->adminCreate($this->admin(), self::CLIENT, ['name' => 'Local', 'redirectUris' => ['http://127.0.0.1:8080/cb']]);
        $this->adminCreateRefused($this->admin(), self::CLIENT, ['name' => 'Lan', 'redirectUris' => ['http://192.168.1.5/cb']]);
    }

    public function test_deleting_a_client_revokes_its_grants_and_refresh_tokens(): void
    {
        $this->enableProvider();
        $clientId = $this->manualClient()['client_id'];
        $pkce = $this->pkce();
        $code = $this->obtainCode($clientId, $pkce['challenge']);
        $refresh = (string) $this->postJson('/oidc/token', $this->tokenForm($clientId, $code, $pkce['verifier']))->assertOk()->json('refresh_token');

        $this->assertSame('forbidden', $this->adminUpdateRefused($this->admin(), self::CLIENT, $clientId, ['name' => 'Renamed'])['type']);
        $this->adminDestroy($this->admin(), self::CLIENT, $clientId);
        $this->assertSame(0, FederationClient::query()->count());
        $this->assertNotNull(FederationGrant::query()->firstOrFail()->revoked_at);
        $this->assertSame(0, FederationRefreshToken::query()->whereNull('revoked_at')->count());
        $this->postJson('/oidc/token', ['grant_type' => 'refresh_token', 'client_id' => $clientId, 'refresh_token' => $refresh])->assertStatus(401);
        $this->assertSame('notFound', $this->adminDestroyRefused($this->admin(), self::CLIENT, $clientId)['type']);
        $this->assertSame('notFound', $this->adminDestroyRefused($this->admin(), self::CLIENT, '../x')['type']);
    }

    public function test_the_provider_settings_are_not_exposed_by_the_generic_settings_api(): void
    {
        $this->settings()->secret();
        $this->assertNotContains('federation_secret', SettingKeys::all());
        $this->assertNotContains('federation_provider_enabled', SettingKeys::all());
        $state = $this->withBearer($this->admin())->getJson('/api/v1/admin/state')->assertOk();
        $this->assertStringNotContainsString((string) AppSetting::getValue('federation_secret'), (string) $state->getContent());
        $this->assertStringNotContainsString((string) AppSetting::getValue('federation_secret'), (string) json_encode($this->provider()));
    }
}
