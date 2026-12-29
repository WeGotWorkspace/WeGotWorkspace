<?php

declare(strict_types=1);

namespace Tests\Feature\Admin;

use App\Models\AppSetting;
use App\Services\Settings\SettingKeys;
use Tests\Support\AdminOverJmap;
use Tests\Support\AdminTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

final class AdminSettingsTest extends WgwDatabaseTestCase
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

    public function test_legacy_smtp_settings_persist_in_admin_settings(): void
    {
        $token = $this->adminBearerToken();

        $this->assertNull($this->saveAdminSettings($token, [
            SettingKeys::MAIL_SMTP_HOST => 'smtp.example.test',
            SettingKeys::MAIL_SMTP_PORT => 587,
            SettingKeys::MAIL_SMTP_SECURITY => 'starttls',
        ]));

        $this->adminSettingsResponse($token)
            ->assertJsonMissingPath('mail.imapHost')
            ->assertJsonPath('mail.smtpHost', 'smtp.example.test')
            ->assertJsonPath('mail.smtpPort', 587)
            ->assertJsonPath('mail.smtpSecurity', 'starttls');
    }

    public function test_rtc_settings_persist_in_admin_settings(): void
    {
        $token = $this->adminBearerToken();

        $this->assertNull($this->saveAdminSettings($token, [
            SettingKeys::RTC_STUN_URL => 'stun:stun.example.test:3478,stuns:stun-backup.example.test:5349',
            SettingKeys::RTC_TURN_URL => 'turn:turn.example.test:3478?transport=udp',
            SettingKeys::RTC_TURN_SECRET => 'rtc-secret',
        ]));

        $this->adminSettingsResponse($token)
            ->assertJsonPath('rtc.turnSecretSet', true)
            ->assertJsonPath('rtc.stunUrls', 'stun:stun.example.test:3478, stuns:stun-backup.example.test:5349')
            ->assertJsonPath('rtc.turnUrls', 'turn:turn.example.test:3478?transport=udp');
    }

    public function test_outside_link_previews_switch_defaults_on_and_persists(): void
    {
        $token = $this->adminBearerToken();

        $this->adminSettingsResponse($token)
            ->assertJsonPath('rtc.linkPreviewsExternalEnabled', true);

        $this->assertNull($this->saveAdminSettings($token, [SettingKeys::LINK_PREVIEWS_EXTERNAL_ENABLED => 'false']));
        $this->assertFalse(AppSetting::getValue(SettingKeys::LINK_PREVIEWS_EXTERNAL_ENABLED, true));

        $this->adminSettingsResponse($token)
            ->assertJsonPath('rtc.linkPreviewsExternalEnabled', false);
    }

    public function test_webdav_and_app_toggles_persist_in_admin_settings(): void
    {
        $token = $this->adminBearerToken();

        $this->assertNull($this->saveAdminSettings($token, [
            SettingKeys::BROWSER_PLUGIN => false,
            SettingKeys::CALENDAR_ENABLED => false,
            SettingKeys::CONTACTS_ENABLED => true,
            SettingKeys::TIMEZONE => 'Europe/Amsterdam',
        ]));

        $this->adminSettingsResponse($token)
            ->assertJsonPath('webdav.sabreUi', false)
            ->assertJsonPath('webdav.timezone', 'Europe/Amsterdam')
            ->assertJsonPath('apps.calendars', false)
            ->assertJsonPath('apps.contacts', true);
    }

    public function test_imip_caps_persist_in_admin_settings(): void
    {
        $token = $this->adminBearerToken();

        $this->adminSettingsResponse($token)
            ->assertJsonPath('apps.imipExternalEnabled', true)
            ->assertJsonPath('apps.imipHourlyLimit', 100)
            ->assertJsonPath('apps.imipDailyLimit', 300);

        $this->assertNull($this->saveAdminSettings($token, [
            SettingKeys::IMIP_EXTERNAL_ENABLED => false,
            SettingKeys::IMIP_HOURLY_LIMIT => 25,
            SettingKeys::IMIP_DAILY_LIMIT => 400,
        ]));

        $this->adminSettingsResponse($token)
            ->assertJsonPath('apps.imipExternalEnabled', false)
            ->assertJsonPath('apps.imipHourlyLimit', 25)
            ->assertJsonPath('apps.imipDailyLimit', 400);
    }

    public function test_hourly_invite_limit_is_clamped_to_the_daily_cap(): void
    {
        $token = $this->adminBearerToken();

        $this->assertNull($this->saveAdminSettings($token, [
            SettingKeys::IMIP_HOURLY_LIMIT => 500,
        ]));

        $this->adminSettingsResponse($token)
            ->assertJsonPath('apps.imipHourlyLimit', 300)
            ->assertJsonPath('apps.imipDailyLimit', 300);

        $this->setAppSetting(SettingKeys::IMIP_HOURLY_LIMIT, 500);

        $this->adminSettingsResponse($token)
            ->assertJsonPath('apps.imipHourlyLimit', 300);

        $this->assertNull($this->saveAdminSettings($token, [
            SettingKeys::IMIP_HOURLY_LIMIT => 500,
            SettingKeys::IMIP_DAILY_LIMIT => 600,
        ]));

        $this->adminSettingsResponse($token)
            ->assertJsonPath('apps.imipHourlyLimit', 500)
            ->assertJsonPath('apps.imipDailyLimit', 600);

        $this->assertNull($this->saveAdminSettings($token, [
            SettingKeys::IMIP_DAILY_LIMIT => 200,
        ]));

        $this->adminSettingsResponse($token)
            ->assertJsonPath('apps.imipHourlyLimit', 200)
            ->assertJsonPath('apps.imipDailyLimit', 200);
    }

    public function test_admin_save_of_browser_plugin_sets_the_marker(): void
    {
        $token = $this->adminBearerToken();

        $this->assertNull($this->saveAdminSettings($token, [
            SettingKeys::BROWSER_PLUGIN => true,
        ]));

        $this->assertTrue(AppSetting::getValue('browser_plugin_admin_set'));
        $this->assertTrue(AppSetting::getValue(SettingKeys::BROWSER_PLUGIN));
    }

    public function test_mcp_kill_switch_persists_in_admin_state(): void
    {
        $token = $this->adminBearerToken();

        $this->adminSettingsResponse($token)
            ->assertJsonPath('mcp.enabled', false);

        $this->assertNull($this->saveAdminSettings($token, [
            SettingKeys::MCP_ENABLED => true,
        ]));

        $this->adminSettingsResponse($token)
            ->assertJsonPath('mcp.enabled', true);
    }

    public function test_people_per_call_is_not_an_admin_setting(): void
    {
        $token = $this->adminBearerToken();

        $rtc = $this->adminSettingsResponse($token)->json('rtc');
        $this->assertArrayNotHasKey('maxPeers', $rtc);
        $this->assertArrayNotHasKey('maxPeersWithoutRelayTree', $rtc);
        $this->assertArrayNotHasKey('maxPeersWithRelayTree', $rtc);

        // An older admin that still sends the setting saves fine; the value is not stored.
        $this->assertNull($this->saveAdminSettings($token, ['meet_max_peers' => 8]));
        $this->assertSame('', (string) AppSetting::getValue('meet_max_peers', ''));
    }
}
