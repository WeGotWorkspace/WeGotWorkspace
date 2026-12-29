<?php

declare(strict_types=1);

namespace Tests\Feature\Admin;

use App\Models\Principal;
use App\Storage\WgwStorage;
use App\Support\WgwSettings;
use Illuminate\Support\Facades\File;
use Tests\Support\AdminOverJmap;
use Tests\Support\LegacyAdministratorsTeam;
use Tests\Support\WgwDatabaseTestCase;
use Tests\Support\WgwInstallFixture;
use Tests\Support\WgwTestDisks;

final class AdminEndpointsTest extends WgwDatabaseTestCase
{
    use AdminOverJmap;

    private string $dataDir = '';

    protected function setUp(): void
    {
        parent::setUp();

        putenv('WGW_DISABLE_LOGIN_THROTTLE=1');
        $_ENV['WGW_DISABLE_LOGIN_THROTTLE'] = '1';

        $this->dataDir = storage_path('framework/testing/wgw-admin-'.uniqid('', true));
        File::ensureDirectoryExists($this->dataDir.'/updates/backup');
        File::ensureDirectoryExists($this->dataDir.'/install-root');
        WgwInstallFixture::bindInstallRoot($this->dataDir.'/install-root');
        WgwTestDisks::refresh($this->dataDir);
        $this->configureWgwJwtKeys();

        $this->seedAdminAlice();
        $this->seedBobUser();
    }

    protected function tearDown(): void
    {
        if ($this->dataDir !== '' && File::isDirectory($this->dataDir)) {
            File::deleteDirectory($this->dataDir);
        }

        parent::tearDown();
    }

    public function test_admin_state_log_and_group_membership(): void
    {
        $token = $this->adminToken();

        app(WgwStorage::class)->data()->put('updates/process.log', "[2026-01-01T00:00:00+00:00] test line\n");

        $state = $this->withBearer($token)
            ->getJson('/api/v1/admin/state');
        $state->assertOk()
            ->assertJsonStructure(['users', 'groups'])
            ->assertJsonMissingPath('mail')
            ->assertJsonMissingPath('updates');

        $this->adminSettingsResponse($token)
            ->assertOk()
            ->assertJsonStructure([
                'mail',
                'mailDelivery' => ['config', 'capability', 'lastTestSend'],
                'rtc',
                'apps',
                'webdav',
                'logoutUrl',
            ]);

        $this->assertSame(
            ['[2026-01-01T00:00:00+00:00] test line'],
            $this->adminJob($token, 'update', ['id', 'logLines'])['logLines'],
        );
        $this->assertNull($this->updateAdminJob($token, 'update', ['logLines' => []]));
        $this->assertSame([], $this->adminJob($token, 'update', ['id', 'logLines'])['logLines']);

        $update = $this->adminJob($token, 'update');
        foreach (['installedVersion', 'schemaVersion', 'compatible', 'updateAvailable'] as $key) {
            $this->assertArrayHasKey($key, $update);
        }
        $this->assertArrayNotHasKey('backups', $update);

        $this->assertNull($this->saveAdminSettings($token, ['timezone' => 'Europe/Amsterdam']));
        $this->assertSame('Europe/Amsterdam', $this->adminSettingsObject($token)['webdav']['timezone']);

        $this->assertNull($this->saveAdminSettings($token, [
            'rtc_stun_url' => 'stun:stun.example.test:3478,stuns:stun-backup.example.test:5349',
            'rtc_turn_url' => 'turn:turn.example.test:3478?transport=udp,turns:turn-backup.example.test:5349?transport=tcp',
            'rtc_turn_secret' => 'rtc-secret',
        ]));

        $this->adminSettingsResponse($token)
            ->assertJsonPath('rtc.turnSecretSet', true)
            ->assertJsonPath('rtc.stunUrls', 'stun:stun.example.test:3478, stuns:stun-backup.example.test:5349')
            ->assertJsonPath('rtc.turnUrls', 'turn:turn.example.test:3478?transport=udp, turns:turn-backup.example.test:5349?transport=tcp');

        $this->withBearer($token)
            ->putJson('/api/v1/admin/groups/administrators/members/bob')
            ->assertNoContent();

        $state->assertOk();
        $this->withBearer($token)
            ->getJson('/api/v1/admin/state')
            ->assertOk()
            ->assertJsonFragment(['username' => 'bob']);
    }

    public function test_admin_users_and_groups_crud(): void
    {
        $this->setAppSettings([
            WgwSettings::CALENDAR_ENABLED => false,
            WgwSettings::CONTACTS_ENABLED => false,
        ]);

        $token = $this->adminToken();

        $this->withBearer($token)
            ->postJson('/api/v1/admin/users', [
                'username' => 'carol',
                'password' => 'carol-secret',
                'displayName' => 'Carol',
                'email' => 'carol@example.test',
                'groups' => [],
            ])
            ->assertNoContent();

        $this->withBearer($token)
            ->patchJson('/api/v1/admin/users/carol', [
                'displayName' => 'Carol Updated',
                'email' => 'carol.updated@example.test',
            ])
            ->assertNoContent();

        $this->withBearer($token)
            ->postJson('/api/v1/admin/groups', [
                'name' => 'Support Team',
                'displayName' => 'Support Team',
            ])
            ->assertNoContent();

        $this->withBearer($token)
            ->patchJson('/api/v1/admin/groups/support-team', [
                'displayName' => 'Support',
                'members' => ['bob', 'carol'],
            ])
            ->assertNoContent();

        $state = $this->withBearer($token)
            ->getJson('/api/v1/admin/state');
        $state->assertOk();
        $usernames = array_column($state->json('users'), 'username');
        $this->assertContains('carol', $usernames);
        $groupIds = array_column($state->json('groups'), 'id');
        $this->assertContains('principals/groups/support-team', $groupIds);

        $this->withBearer($token)
            ->deleteJson('/api/v1/admin/users/carol')
            ->assertNoContent();

        $this->withBearer($token)
            ->deleteJson('/api/v1/admin/groups/support-team')
            ->assertOk();
    }

    public function test_non_admin_cannot_access_admin_routes(): void
    {
        $token = (string) $this->postJson('/api/v1/auth/token', [
            'username' => 'bob',
            'password' => 'secret',
        ])->json('access_token');

        $this->withBearer($token)
            ->getJson('/api/v1/admin/state')
            ->assertForbidden();
    }

    private function adminToken(): string
    {
        return (string) $this->postJson('/api/v1/auth/token', [
            'username' => 'alice',
            'password' => 'secret',
        ])->json('access_token');
    }

    private function seedAdminAlice(): void
    {
        $this->seedWgwUser('alice', displayName: 'Alice');
        $alice = Principal::forUsername('alice');
        $this->assertNotNull($alice);
        $group = $this->seedWgwGroup(LegacyAdministratorsTeam::URI, 'Administrators');
        $this->addPrincipalToGroup($group, $alice);
        $this->grantAdminRole($alice);
    }

    private function seedBobUser(): void
    {
        $this->seedWgwUser('bob', displayName: 'Bob');
    }
}
