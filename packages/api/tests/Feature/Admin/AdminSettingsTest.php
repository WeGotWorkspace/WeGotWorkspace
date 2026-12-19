<?php

declare(strict_types=1);

namespace Tests\Feature\Admin;

use App\Models\AppSetting;
use App\Services\Settings\SettingKeys;
use Tests\Support\AdminTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

final class AdminSettingsTest extends WgwDatabaseTestCase
{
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

    public function test_legacy_smtp_settings_persist_in_admin_state(): void
    {
        $token = $this->adminBearerToken();

        $response = $this->withBearer($token)
            ->putJson('/api/v1/admin/settings', [
                'values' => [
                    SettingKeys::MAIL_SMTP_HOST => 'smtp.example.test',
                    SettingKeys::MAIL_SMTP_PORT => 587,
                    SettingKeys::MAIL_SMTP_SECURITY => 'starttls',
                ],
            ]);
        $response->assertOk()->assertJsonPath('ok', true);
        $saved = $response->json('saved');
        $this->assertContains(SettingKeys::MAIL_SMTP_HOST, $saved);

        $this->withBearer($token)
            ->getJson('/api/v1/admin/state')
            ->assertOk()
            ->assertJsonMissingPath('mail.imapHost')
            ->assertJsonPath('mail.smtpHost', 'smtp.example.test')
            ->assertJsonPath('mail.smtpPort', 587)
            ->assertJsonPath('mail.smtpSecurity', 'starttls');
    }

    public function test_rtc_settings_persist_in_admin_state(): void
    {
        $token = $this->adminBearerToken();

        $this->withBearer($token)
            ->putJson('/api/v1/admin/settings', [
                'values' => [
                    SettingKeys::RTC_STUN_URL => 'stun:stun.example.test:3478,stuns:stun-backup.example.test:5349',
                    SettingKeys::RTC_TURN_URL => 'turn:turn.example.test:3478?transport=udp',
                    SettingKeys::RTC_TURN_SECRET => 'rtc-secret',
                ],
            ])
            ->assertOk();

        $this->withBearer($token)
            ->getJson('/api/v1/admin/state')
            ->assertOk()
            ->assertJsonPath('rtc.turnSecretSet', true)
            ->assertJsonPath('rtc.stunUrls', 'stun:stun.example.test:3478, stuns:stun-backup.example.test:5349')
            ->assertJsonPath('rtc.turnUrls', 'turn:turn.example.test:3478?transport=udp');
    }

    public function test_outside_link_previews_switch_defaults_on_and_persists(): void
    {
        $token = $this->adminBearerToken();

        $this->withBearer($token)
            ->getJson('/api/v1/admin/state')
            ->assertOk()
            ->assertJsonPath('rtc.linkPreviewsExternalEnabled', true);

        $saved = $this->withBearer($token)
            ->putJson('/api/v1/admin/settings', [
                'values' => [SettingKeys::LINK_PREVIEWS_EXTERNAL_ENABLED => 'false'],
            ])
            ->assertOk()
            ->json('saved');
        $this->assertContains(SettingKeys::LINK_PREVIEWS_EXTERNAL_ENABLED, $saved);
        $this->assertFalse(AppSetting::getValue(SettingKeys::LINK_PREVIEWS_EXTERNAL_ENABLED, true));

        $this->withBearer($token)
            ->getJson('/api/v1/admin/state')
            ->assertOk()
            ->assertJsonPath('rtc.linkPreviewsExternalEnabled', false);
    }

    public function test_webdav_and_app_toggles_persist_in_admin_state(): void
    {
        $token = $this->adminBearerToken();

        $this->withBearer($token)
            ->putJson('/api/v1/admin/settings', [
                'values' => [
                    SettingKeys::BROWSER_PLUGIN => false,
                    SettingKeys::CALENDAR_ENABLED => false,
                    SettingKeys::CONTACTS_ENABLED => true,
                    SettingKeys::TIMEZONE => 'Europe/Amsterdam',
                ],
            ])
            ->assertOk();

        $this->withBearer($token)
            ->getJson('/api/v1/admin/state')
            ->assertOk()
            ->assertJsonPath('webdav.sabreUi', false)
            ->assertJsonPath('webdav.timezone', 'Europe/Amsterdam')
            ->assertJsonPath('apps.calendars', false)
            ->assertJsonPath('apps.contacts', true);
    }

    public function test_imip_caps_persist_in_admin_state(): void
    {
        $token = $this->adminBearerToken();

        $this->withBearer($token)
            ->getJson('/api/v1/admin/state')
            ->assertOk()
            ->assertJsonPath('apps.imipExternalEnabled', true)
            ->assertJsonPath('apps.imipHourlyLimit', 100)
            ->assertJsonPath('apps.imipDailyLimit', 300);

        $saved = $this->withBearer($token)
            ->putJson('/api/v1/admin/settings', [
                'values' => [
                    SettingKeys::IMIP_EXTERNAL_ENABLED => false,
                    SettingKeys::IMIP_HOURLY_LIMIT => 25,
                    SettingKeys::IMIP_DAILY_LIMIT => 400,
                ],
            ])
            ->assertOk()
            ->json('saved');
        $this->assertContains(SettingKeys::IMIP_EXTERNAL_ENABLED, $saved);
        $this->assertContains(SettingKeys::IMIP_HOURLY_LIMIT, $saved);
        $this->assertContains(SettingKeys::IMIP_DAILY_LIMIT, $saved);

        $this->withBearer($token)
            ->getJson('/api/v1/admin/state')
            ->assertOk()
            ->assertJsonPath('apps.imipExternalEnabled', false)
            ->assertJsonPath('apps.imipHourlyLimit', 25)
            ->assertJsonPath('apps.imipDailyLimit', 400);
    }

    public function test_hourly_invite_limit_is_clamped_to_the_daily_cap(): void
    {
        $token = $this->adminBearerToken();

        $this->withBearer($token)
            ->putJson('/api/v1/admin/settings', [
                'values' => [
                    SettingKeys::IMIP_HOURLY_LIMIT => 500,
                ],
            ])
            ->assertOk();

        $this->withBearer($token)
            ->getJson('/api/v1/admin/state')
            ->assertOk()
            ->assertJsonPath('apps.imipHourlyLimit', 300)
            ->assertJsonPath('apps.imipDailyLimit', 300);

        $this->setAppSetting(SettingKeys::IMIP_HOURLY_LIMIT, 500);

        $this->withBearer($token)
            ->getJson('/api/v1/admin/state')
            ->assertOk()
            ->assertJsonPath('apps.imipHourlyLimit', 300);

        $this->withBearer($token)
            ->putJson('/api/v1/admin/settings', [
                'values' => [
                    SettingKeys::IMIP_HOURLY_LIMIT => 500,
                    SettingKeys::IMIP_DAILY_LIMIT => 600,
                ],
            ])
            ->assertOk();

        $this->withBearer($token)
            ->getJson('/api/v1/admin/state')
            ->assertOk()
            ->assertJsonPath('apps.imipHourlyLimit', 500)
            ->assertJsonPath('apps.imipDailyLimit', 600);

        $this->withBearer($token)
            ->putJson('/api/v1/admin/settings', [
                'values' => [
                    SettingKeys::IMIP_DAILY_LIMIT => 200,
                ],
            ])
            ->assertOk();

        $this->withBearer($token)
            ->getJson('/api/v1/admin/state')
            ->assertOk()
            ->assertJsonPath('apps.imipHourlyLimit', 200)
            ->assertJsonPath('apps.imipDailyLimit', 200);
    }

    public function test_admin_save_of_browser_plugin_sets_the_marker(): void
    {
        $token = $this->adminBearerToken();

        $this->withBearer($token)
            ->putJson('/api/v1/admin/settings', [
                'values' => [
                    SettingKeys::BROWSER_PLUGIN => true,
                ],
            ])
            ->assertOk();

        $this->assertTrue(AppSetting::getValue('browser_plugin_admin_set'));
        $this->assertTrue(AppSetting::getValue(SettingKeys::BROWSER_PLUGIN));
    }

    public function test_mcp_kill_switch_persists_in_admin_state(): void
    {
        $token = $this->adminBearerToken();

        $this->withBearer($token)
            ->getJson('/api/v1/admin/state')
            ->assertOk()
            ->assertJsonPath('mcp.enabled', false);

        $this->withBearer($token)
            ->putJson('/api/v1/admin/settings', [
                'values' => [
                    SettingKeys::MCP_ENABLED => true,
                ],
            ])
            ->assertOk();

        $this->withBearer($token)
            ->getJson('/api/v1/admin/state')
            ->assertOk()
            ->assertJsonPath('mcp.enabled', true);
    }

    public function test_meet_max_peers_is_twelve(): void
    {
        $token = $this->adminBearerToken();

        $this->withBearer($token)
            ->getJson('/api/v1/admin/state')
            ->assertOk()
            ->assertJsonPath('rtc.maxPeers', null)
            ->assertJsonPath('rtc.maxPeersWithoutRelayTree', 12)
            ->assertJsonPath('rtc.maxPeersWithRelayTree', 12);

        $this->withBearer($token)
            ->putJson('/api/v1/admin/settings', ['values' => [SettingKeys::MEET_MAX_PEERS => 12]])
            ->assertOk();
        $this->assertSame('12', (string) AppSetting::getValue(SettingKeys::MEET_MAX_PEERS));
        $this->withBearer($token)->getJson('/api/v1/admin/state')->assertJsonPath('rtc.maxPeers', 12);

        // Anything else snaps to 12, the cap with or without the relay tree.
        $this->withBearer($token)
            ->putJson('/api/v1/admin/settings', ['values' => [SettingKeys::MEET_MAX_PEERS => 6]])
            ->assertOk();
        $this->withBearer($token)->getJson('/api/v1/admin/state')->assertJsonPath('rtc.maxPeers', 12);
        $this->withBearer($token)
            ->putJson('/api/v1/admin/settings', ['values' => [SettingKeys::MEET_MAX_PEERS => '40']])
            ->assertOk();
        $this->withBearer($token)->getJson('/api/v1/admin/state')->assertJsonPath('rtc.maxPeers', 12);

        // Empty clears the choice.
        $this->withBearer($token)
            ->putJson('/api/v1/admin/settings', ['values' => [SettingKeys::MEET_MAX_PEERS => '']])
            ->assertOk();
        $this->withBearer($token)->getJson('/api/v1/admin/state')->assertJsonPath('rtc.maxPeers', null);
    }
}
