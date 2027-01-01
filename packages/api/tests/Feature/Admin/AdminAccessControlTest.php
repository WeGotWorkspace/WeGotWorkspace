<?php

declare(strict_types=1);

namespace Tests\Feature\Admin;

use App\Models\AppSetting;
use App\Services\Jmap\JmapCapabilities;
use Tests\Support\AdminOverJmap;
use Tests\Support\AdminTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

final class AdminAccessControlTest extends WgwDatabaseTestCase
{
    use AdminOverJmap;
    use AdminTestFixtures;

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

    public function test_guest_cannot_access_admin_endpoints(): void
    {
        $this->getJson('/api/v1/admin/state')->assertUnauthorized();
        $this->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::ADMIN],
            'methodCalls' => [['AdminUser/set', ['accountId' => 'alice', 'create' => ['new' => ['username' => 'intruder']]], 'c']],
        ])->assertUnauthorized();
        $this->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::ADMIN],
            'methodCalls' => [['AdminSettings/get', ['accountId' => 'alice'], 'c']],
        ])->assertUnauthorized();
    }

    public function test_regular_users_cannot_access_admin_endpoints(): void
    {
        foreach (['bob' => $this->userBearerToken(), 'carol' => $this->carolBearerToken()] as $user => $token) {
            $this->withBearer($token)->getJson('/api/v1/admin/state')->assertForbidden();
            $this->adminJmap($token, [['AdminUser/set', ['accountId' => $user, 'create' => ['new' => [
                'username' => 'intruder',
                'password' => 'intruder-secret',
            ]]], 'c']])
                ->assertStatus(400)
                ->assertJsonPath('type', 'urn:ietf:params:jmap:error:unknownCapability');
        }
    }

    public function test_regular_users_cannot_use_the_admin_jmap_types(): void
    {
        foreach (['bob' => $this->userBearerToken(), 'carol' => $this->carolBearerToken()] as $account => $token) {
            // The capability is not in their Session, so no admin method runs at all.
            $session = $this->withBearer($token)->getJson('/api/v1/jmap/session')->assertOk();
            $this->assertArrayNotHasKey(JmapCapabilities::ADMIN, $session->json('capabilities'));
            foreach ([
                ['AdminSettings/get', ['ids' => ['singleton']]],
                ['AdminSettings/set', ['update' => ['singleton' => ['values' => ['timezone' => 'Europe/Amsterdam']]]]],
                ['AdminSecurityPolicy/get', ['ids' => ['singleton']]],
                ['AdminStorage/get', ['ids' => ['singleton']]],
                ['AdminMailDelivery/test', []],
                ['AdminJob/get', ['ids' => ['update']]],
                ['AdminJob/get', ['ids' => ['update'], 'properties' => ['id', 'inProgress']]],
                ['AdminJob/set', ['create' => ['j' => ['kind' => 'search_reindex']]]],
                ['AdminJob/set', ['create' => ['j' => ['kind' => 'update', 'action' => 'check']]]],
                ['AdminBackup/query', []],
                ['AdminBackup/set', ['destroy' => ['example.zip']]],
            ] as [$method, $args]) {
                $this->assertAdminCapabilityRefused($token, $method, $args, $account);
            }
        }
        $this->assertNotSame('Europe/Amsterdam', AppSetting::getValue('timezone'));
    }

    public function test_admin_can_read_admin_state_and_settings(): void
    {
        $token = $this->adminBearerToken();
        $this->withBearer($token)
            ->getJson('/api/v1/admin/state')
            ->assertOk()
            ->assertJsonStructure(['users', 'groups']);

        $settings = $this->adminSettingsObject($token);
        foreach (['mail', 'rtc', 'apps', 'webdav', 'logoutUrl'] as $key) {
            $this->assertArrayHasKey($key, $settings);
        }
        foreach (['config', 'capability', 'lastTestSend'] as $key) {
            $this->assertArrayHasKey($key, $settings['mailDelivery']);
        }
        $update = $this->adminJob($token, 'update');
        $this->assertArrayHasKey('installedVersion', $update);
        $this->assertArrayHasKey('schemaVersion', $update);
    }

    public function test_non_admin_cannot_read_own_data_via_admin_state(): void
    {
        $this->withBearer($this->userBearerToken())
            ->getJson('/api/v1/admin/state')
            ->assertForbidden();
    }
}
