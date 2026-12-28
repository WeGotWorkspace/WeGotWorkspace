<?php

declare(strict_types=1);

namespace Tests\Feature\Settings;

use App\Models\Principal;
use Illuminate\Support\Facades\File;
use Tests\Support\LegacyAdministratorsTeam;
use Tests\Support\SettingsOverJmap;
use Tests\Support\WgwDatabaseTestCase;

final class SettingsEndpointsTest extends WgwDatabaseTestCase
{
    use SettingsOverJmap;

    private string $dataDir = '';

    protected function setUp(): void
    {
        parent::setUp();

        putenv('WGW_DISABLE_LOGIN_THROTTLE=1');
        $this->dataDir = storage_path('framework/testing/wgw-'.uniqid('', true));
        File::ensureDirectoryExists($this->dataDir.'/drive');
        config(['wgw.data_dir' => $this->dataDir]);
        $this->configureWgwJwtKeys();
        $this->seedAlice();
    }

    protected function tearDown(): void
    {
        if ($this->dataDir !== '' && File::isDirectory($this->dataDir)) {
            File::deleteDirectory($this->dataDir);
        }
        parent::tearDown();
    }

    public function test_user_settings_require_auth(): void
    {
        $this->postJson('/api/v1/jmap', [
            'using' => ['urn:ietf:params:jmap:core', 'urn:wgw:jmap:settings'],
            'methodCalls' => [['UserSettings/get', ['accountId' => 'alice'], 'g']],
        ])->assertUnauthorized();
    }

    public function test_user_settings_get_and_set(): void
    {
        $token = $this->issueBearerToken();

        $settings = $this->userSettings($token, 'alice');
        $this->assertSame('alice', $settings['username']);
        $this->assertArrayNotHasKey('mail', $settings);
        $this->assertArrayNotHasKey('mailServer', $settings);
        $this->assertFalse($settings['mcpEnabled']);

        $this->assertSettingsUpdated($this->updateUserSettings($token, 'alice', [
            'displayName' => 'Alice Updated',
            'email' => 'alice.updated@example.test',
            'currentPassword' => 'secret',
        ]));
        $settings = $this->userSettings($token, 'alice');
        $this->assertSame('Alice Updated', $settings['displayName']);
        $this->assertSame('alice.updated@example.test', $settings['email']);
    }

    public function test_the_session_advertises_the_settings_capability_with_its_push_type(): void
    {
        $session = $this->withBearer($this->issueBearerToken())->getJson('/api/v1/jmap/session')->assertOk();

        $this->assertArrayHasKey('urn:wgw:jmap:settings', (array) $session->json('capabilities'));
        $this->assertSame('UserSettings', $session->json('accounts.alice.accountCapabilities')['urn:wgw:jmap:settings']['pushType'] ?? null);
    }

    public function test_user_settings_include_group_membership(): void
    {
        $this->seedWgwGroup(LegacyAdministratorsTeam::URI, 'Administrators');
        $support = $this->seedWgwGroup('principals/groups/support', 'Support');
        $alice = Principal::forUsername('alice');
        $this->assertNotNull($alice);
        $this->addPrincipalToGroup($support, $alice);

        $ids = array_column($this->userSettings($this->issueBearerToken(), 'alice')['groups'], 'id');
        $this->assertContains('principals/groups/support', $ids);
    }

    public function test_user_settings_report_the_admin_role_and_not_team_membership(): void
    {
        // Membership of the old "Administrators" Team does not make an admin (#1925).
        $admins = $this->seedWgwGroup(LegacyAdministratorsTeam::URI, 'Administrators');
        $alice = Principal::forUsername('alice');
        $this->assertNotNull($alice);
        $this->addPrincipalToGroup($admins, $alice);

        $this->assertFalse($this->userSettings($this->issueBearerToken(), 'alice')['isAdmin']);

        $this->grantAdminRole('alice');
        $this->assertTrue($this->userSettings($this->issueBearerToken(), 'alice')['isAdmin']);
    }

    private function seedAlice(): void
    {
        $this->setAppSettings([
            'auth_realm' => 'SabreDAV',
        ]);
        $this->seedWgwUser('alice', email: 'old@example.test', displayName: 'Old Name');
    }
}
