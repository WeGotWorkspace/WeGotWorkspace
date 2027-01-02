<?php

declare(strict_types=1);

namespace Tests\Feature\Settings;

use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\ConfiguresMcp;
use Tests\Support\SettingsOverJmap;
use Tests\Support\SettingsTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

final class SettingsAccessControlTest extends WgwDatabaseTestCase
{
    use ConfiguresMcp;
    use SettingsOverJmap;
    use SettingsTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpSettingsFixtures();
    }

    protected function tearDown(): void
    {
        $this->tearDownSettingsFixtures();
        parent::tearDown();
    }

    /**
     * @return iterable<string, array{0: string, 1: string, 2: array<string, mixed>|null}>
     */
    public static function guestSettingsRoutesProvider(): iterable
    {
        yield 'POST jmap (UserSettings)' => ['POST', '/api/v1/jmap', ['using' => ['urn:ietf:params:jmap:core', 'urn:wgw:jmap:settings'], 'methodCalls' => [['UserSettings/set', ['accountId' => 'bob', 'update' => ['singleton' => ['displayName' => 'Guest']]], 's']]]];
        yield 'POST jmap McpGrant/get' => ['POST', '/api/v1/jmap', [
            'using' => ['urn:ietf:params:jmap:core', 'urn:wgw:jmap:account-security'],
            'methodCalls' => [['McpGrant/get', ['accountId' => 'bob'], 'a']],
        ]];
    }

    #[DataProvider('guestSettingsRoutesProvider')]
    public function test_guest_settings_routes_return_unauthorized(string $method, string $uri, ?array $body): void
    {
        if ($method === 'GET') {
            $this->getJson($uri)->assertUnauthorized();
        } else {
            $this->json($method, $uri, $body ?? [])->assertUnauthorized();
        }
    }

    public function test_regular_user_can_read_and_update_own_settings(): void
    {
        $token = $this->userBearerToken();

        $this->assertSame('bob', $this->userSettings($token, 'bob')['username']);

        $this->assertSettingsUpdated($this->updateUserSettings($token, 'bob', ['displayName' => 'Bob Self']));
        $settings = $this->userSettings($token, 'bob');
        $this->assertSame('bob', $settings['username']);
        $this->assertSame('Bob Self', $settings['displayName']);
    }

    public function test_admin_can_read_and_update_own_settings_not_other_users(): void
    {
        $adminToken = $this->adminBearerToken();

        $this->assertSame('alice', $this->userSettings($adminToken, 'alice')['username']);

        $this->assertSettingsUpdated($this->updateUserSettings($adminToken, 'alice', ['displayName' => 'Alice Admin']));
        $this->assertSame('Alice Admin', $this->userSettings($adminToken, 'alice')['displayName']);

        // An admin's token cannot reach another account's settings.
        $other = $this->settingsJmap($adminToken, [['UserSettings/set', ['accountId' => 'bob', 'update' => ['singleton' => ['displayName' => 'Renamed']]], 's']]);
        $this->assertSame('accountNotFound', $other->json('methodResponses.0.1.type'));
        $this->assertSame('Bob', $this->userSettings($this->userBearerToken(), 'bob')['displayName']);
    }

    public function test_regular_user_settings_include_mcp_enabled_without_admin_api(): void
    {
        $token = $this->userBearerToken();

        $this->disableMcp();
        $this->assertFalse($this->userSettings($token, 'bob')['mcpEnabled']);

        $this->enableMcp();
        $this->assertTrue($this->userSettings($token, 'bob')['mcpEnabled']);
    }
}
