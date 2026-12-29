<?php

declare(strict_types=1);

namespace Tests\Feature\Admin;

use App\Services\Jmap\Admin\AdminAccess;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Push\JmapPushStateResolver;
use Tests\Support\AdminOverJmap;
use Tests\Support\AdminTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The urn:wgw:jmap:admin types of #3231: only an admin's Session has the capability, every
 * method checks the role again, writes move the type's state and its push type.
 */
final class AdminJmapTypesTest extends WgwDatabaseTestCase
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

    public function test_only_an_admin_session_has_the_admin_capability(): void
    {
        $admin = $this->withBearer($this->adminBearerToken())->getJson('/api/v1/jmap/session')->assertOk();
        $this->assertArrayHasKey(JmapCapabilities::ADMIN, $admin->json('capabilities'));
        $this->assertSame(JmapCapabilities::ADMIN, $admin->json('capabilities')['https://wegotworkspace.org/jmap/methods']['methods']['AdminSettings/get']);

        $member = $this->withBearer($this->userBearerToken())->getJson('/api/v1/jmap/session')->assertOk();
        $this->assertArrayNotHasKey(JmapCapabilities::ADMIN, $member->json('capabilities'));
        $this->assertArrayNotHasKey('AdminSettings/get', $member->json('capabilities')['https://wegotworkspace.org/jmap/methods']['methods']);
    }

    public function test_a_member_naming_the_capability_is_refused_before_any_method_runs(): void
    {
        $this->adminJmap($this->userBearerToken(), [['AdminSettings/get', ['accountId' => 'bob'], 'c']])
            ->assertStatus(400)
            ->assertJsonPath('type', 'urn:ietf:params:jmap:error:unknownCapability');
    }

    public function test_every_admin_method_checks_the_role_itself(): void
    {
        // A member reaching a method (say the capability set was widened by mistake) is refused.
        $access = app(AdminAccess::class);
        $this->expectException(JmapMethodException::class);
        $access->assert('bob');
    }

    public function test_settings_read_and_write_move_the_state_and_the_push_type(): void
    {
        $token = $this->adminBearerToken();
        $before = $this->adminOk($token, 'AdminSettings/get');
        $object = $before['list'][0];
        $this->assertSame('singleton', $object['id']);
        $this->assertArrayHasKey('rtc', $object);
        $this->assertArrayHasKey('securityWarnings', $object);
        $this->assertArrayNotHasKey('users', $object);
        $pushBefore = $this->pushState('alice', 'AdminSettings');
        $this->assertSame($before['state'], $pushBefore);

        $this->assertNull($this->saveAdminSettings($token, ['rtc_stun_url' => 'stun:stun.example.test:3478']));

        $after = $this->adminOk($token, 'AdminSettings/get');
        $this->assertSame('stun:stun.example.test:3478', $after['list'][0]['rtc']['stunUrls']);
        $this->assertNotSame($before['state'], $after['state']);
        $this->assertSame($after['state'], $this->pushState('alice', 'AdminSettings'));
        $changes = $this->adminOk($token, 'AdminSettings/changes', ['sinceState' => $before['state']]);
        $this->assertSame(['singleton'], $changes['updated']);
    }

    public function test_settings_refuse_create_destroy_and_unknown_properties(): void
    {
        $token = $this->adminBearerToken();
        $result = $this->adminOk($token, 'AdminSettings/set', [
            'create' => ['n' => []],
            'destroy' => ['singleton'],
            'update' => ['singleton' => ['users' => []]],
        ]);
        $this->assertSame('singleton', $result['notCreated']['n']['type']);
        $this->assertSame('singleton', $result['notDestroyed']['singleton']['type']);
        $this->assertSame('invalidProperties', $result['notUpdated']['singleton']['type']);
        $this->assertSame(['users'], $result['notUpdated']['singleton']['properties']);
    }

    public function test_a_member_sees_no_admin_push_type(): void
    {
        $resolver = app(JmapPushStateResolver::class);
        $memberTypes = $resolver->enabledTypes(null, 'bob');
        foreach (['AdminSettings', 'AdminSecurityPolicy', 'AdminJob', 'AdminBackup'] as $type) {
            $this->assertNotContains($type, $memberTypes);
            $this->assertContains($type, $resolver->enabledTypes(null, 'alice'));
        }
    }

    public function test_jobs_clear_the_update_log_and_name_the_job_that_moved(): void
    {
        $token = $this->adminBearerToken();
        file_put_contents($this->adminDataDirPath().'/updates/process.log', "[x] one\n[x] two\n");
        $job = $this->adminJob($token, 'update');
        $this->assertSame('update', $job['kind']);
        $this->assertCount(2, $job['logLines']);
        $this->assertArrayNotHasKey('backups', $job);
        $state = $this->adminOk($token, 'AdminJob/get', ['ids' => []])['state'];
        $this->assertSame($state, $this->pushState('alice', 'AdminJob'));

        $this->assertNull($this->updateAdminJob($token, 'update', ['logLines' => []]));

        $this->assertSame([], $this->adminJob($token, 'update')['logLines']);
        $changes = $this->adminOk($token, 'AdminJob/changes', ['sinceState' => $state]);
        $this->assertSame(['update'], $changes['updated']);
        $this->assertSame('invalidProperties', $this->updateAdminJob($token, 'search_reindex', ['logLines' => []])['type']);
        $this->assertSame('forbidden', $this->adminOk($token, 'AdminJob/set', ['destroy' => ['update']])['notDestroyed']['update']['type']);
    }

    public function test_update_progress_properties_skip_the_full_read(): void
    {
        $job = $this->adminJob($this->adminBearerToken(), 'update', ['inProgress', 'phase']);
        $this->assertSame(['id', 'inProgress', 'phase'], array_keys($job));
        $this->assertFalse($job['inProgress']);
    }

    public function test_backups_list_page_delete_and_download_through_a_ticket(): void
    {
        $token = $this->adminBearerToken();
        $zip = new \ZipArchive;
        $path = $this->adminDataDirPath().'/updates/backup/backup-1.0.0-to-1.1.0.zip';
        $zip->open($path, \ZipArchive::CREATE);
        $zip->addFromString('db.sqlite', 'data');
        $zip->close();

        $query = $this->adminOk($token, 'AdminBackup/query', ['limit' => 10]);
        $this->assertSame(['backup-1.0.0-to-1.1.0.zip'], $query['ids']);
        $this->assertSame(1, $query['total']);
        $backup = $this->adminBackups($token)[0];
        $this->assertSame('ab-backup-1.0.0-to-1.1.0.zip', $backup['blobId']);

        $ticket = $this->withBearer($token)->postJson('/api/v1/jmap/download-tickets/alice', [
            'blobId' => $backup['blobId'], 'name' => $backup['name'], 'type' => 'application/zip',
        ])->assertCreated()->json('url');
        $download = $this->get((string) parse_url((string) $ticket, PHP_URL_PATH))->assertOk();
        $this->assertSame('application/zip', $download->headers->get('Content-Type'));

        // A member cannot get a ticket for it.
        $this->withBearer($this->userBearerToken())->postJson('/api/v1/jmap/download-tickets/bob', [
            'blobId' => $backup['blobId'], 'name' => $backup['name'],
        ])->assertNotFound();

        $before = $this->pushState('alice', 'AdminBackup');
        $this->assertNull($this->destroyAdminBackup($token, $backup['id']));
        $this->assertFileDoesNotExist($path);
        $this->assertNotSame($before, $this->pushState('alice', 'AdminBackup'));
        $this->assertSame('notFound', $this->destroyAdminBackup($token, 'nope.zip')['type']);
        $this->get((string) parse_url((string) $ticket, PHP_URL_PATH))->assertNotFound();
    }

    public function test_storage_and_security_policy_are_singletons(): void
    {
        $token = $this->adminBearerToken();
        $storage = $this->adminSingleton($token, 'AdminStorage');
        $this->assertArrayHasKey('kinds', $storage);
        $policy = $this->adminSingleton($token, 'AdminSecurityPolicy');
        $this->assertSame('off', $policy['twoFactor']);
        $impact = $this->adminOk($token, 'AdminSecurityPolicy/impact', ['twoFactor' => 'everyone', 'protocolSignIn' => 'account_password_allowed']);
        $this->assertArrayHasKey('twoFactorPending', $impact);
        [$name, $error] = $this->adminMethod($token, 'AdminSecurityPolicy/impact', ['twoFactor' => 'sometimes']);
        $this->assertSame('error', $name);
        $this->assertSame('invalidArguments', $error['type']);
    }

    public function test_the_test_mail_is_a_method(): void
    {
        [$name, $result] = $this->adminMethod($this->adminBearerToken(), 'AdminMailDelivery/test', ['to' => 'not-an-address']);
        $this->assertSame('error', $name);
        $this->assertSame('invalidArguments', $result['type']);
    }

    public function test_the_old_routes_are_gone_and_admin_state_keeps_only_users_and_teams(): void
    {
        $token = $this->adminBearerToken();
        foreach (['/api/v1/admin/storage', '/api/v1/admin/security-policy', '/api/v1/admin/updates/state', '/api/v1/admin/search/jobs/current'] as $path) {
            $this->assertContains($this->withBearer($token)->getJson($path)->getStatusCode(), [404, 405], $path);
        }
        $state = $this->withBearer($token)->getJson('/api/v1/admin/state')->assertOk()->json();
        $this->assertSame(['users', 'groups'], array_keys($state));
    }

    private function pushState(string $user, string $type): string
    {
        $resolver = app()->make(JmapPushStateResolver::class);

        return $resolver->resolve($user, [$type])['states'][$type]['state'];
    }

    private function adminDataDirPath(): string
    {
        return (fn () => $this->adminDataDir)->call($this);
    }
}
