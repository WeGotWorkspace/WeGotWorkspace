<?php

declare(strict_types=1);

namespace Tests\Feature\Admin;

use App\Services\Settings\SettingKeys;
use Tests\Support\AdminOverJmap;
use Tests\Support\AdminTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

final class AdminRtcDiagnosticsTest extends WgwDatabaseTestCase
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

    public function test_admin_saves_and_reads_rtc_diagnostics(): void
    {
        $token = $this->adminBearerToken();

        $this->adminSettingsPut($token, [
            'values' => [
                SettingKeys::RTC_DEBUG_LOGGING => true,
                SettingKeys::RTC_FORCE_RELAY => true,
            ],
        ])->assertOk();

        $this->adminSettingsResponse($token)
            ->assertOk()
            ->assertJsonPath('rtc.debugLogging', true)
            ->assertJsonPath('rtc.forceRelay', true);

        $this->adminSettingsPut($token, [
            'values' => [
                SettingKeys::RTC_DEBUG_LOGGING => 'false',
                SettingKeys::RTC_FORCE_RELAY => 'false',
            ],
        ])->assertOk();

        $this->adminSettingsResponse($token)
            ->assertOk()
            ->assertJsonPath('rtc.debugLogging', false)
            ->assertJsonPath('rtc.forceRelay', false);
    }

    public function test_the_relay_tree_switch_is_off_by_default_and_round_trips(): void
    {
        $token = $this->adminBearerToken();

        $this->adminSettingsResponse($token)
            ->assertOk()
            ->assertJsonPath('rtc.relayTree', false);

        $this->adminSettingsPut($token, [
            'values' => [SettingKeys::MEET_RELAY_TREE => true],
        ])->assertOk();

        $this->adminSettingsResponse($token)
            ->assertOk()
            ->assertJsonPath('rtc.relayTree', true);

        $this->adminSettingsPut($token, [
            'values' => [SettingKeys::MEET_RELAY_TREE => 'false'],
        ])->assertOk();

        $this->adminSettingsResponse($token)
            ->assertOk()
            ->assertJsonPath('rtc.relayTree', false);
    }
}
