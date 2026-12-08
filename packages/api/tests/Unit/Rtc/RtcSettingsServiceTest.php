<?php

declare(strict_types=1);

namespace Tests\Unit\Rtc;

use App\Services\Rtc\MeetVideoFramesGate;
use App\Services\Rtc\RtcSettingsService;
use App\Services\Settings\SettingKeys;
use Tests\Support\WgwDatabaseTestCase;

final class RtcSettingsServiceTest extends WgwDatabaseTestCase
{
    public function test_public_settings_normalize_bare_stun_host(): void
    {
        $this->setAppSettings([
            SettingKeys::RTC_STUN_URL => 'stun.example.com:3478',
            SettingKeys::RTC_TURN_URL => 'turn.example.com:3478?transport=udp',
            SettingKeys::RTC_TURN_SECRET => 'secret',
        ]);

        $settings = app(RtcSettingsService::class)->publicSettings();

        $this->assertSame(['stunUrls', 'turnAvailable', 'forceRelay', 'debug'], array_keys($settings));
        $this->assertSame('stun:stun.example.com:3478', $settings['stunUrls']);
        $this->assertTrue($settings['turnAvailable']);
        $this->assertFalse($settings['forceRelay']);
        $this->assertFalse($settings['debug']);
    }

    public function test_turn_urls_normalize_bare_hosts(): void
    {
        $this->setAppSettings([
            SettingKeys::RTC_TURN_URL => "turn.example.com:3478?transport=udp\nturns:secure.example.com:5349",
        ]);

        $this->assertSame(
            ['turn:turn.example.com:3478?transport=udp', 'turns:secure.example.com:5349'],
            app(RtcSettingsService::class)->turnUrls(),
        );
    }

    public function test_a_sealed_turn_secret_round_trips_and_a_legacy_row_still_reads(): void
    {
        $service = app(RtcSettingsService::class);
        $sealed = $service->sealTurnSecret('north');

        $this->assertNotSame('north', $sealed);
        $this->setAppSettings([SettingKeys::RTC_TURN_SECRET => $sealed]);
        $this->assertSame('north', $service->turnSecret());

        $this->setAppSettings([SettingKeys::RTC_TURN_SECRET => 'legacy-plain']);
        $this->assertSame('legacy-plain', $service->turnSecret());
    }

    public function test_turn_is_unavailable_without_secret_or_url(): void
    {
        $service = app(RtcSettingsService::class);

        $this->setAppSettings([
            SettingKeys::RTC_TURN_URL => 'turn:relay.example.com',
            SettingKeys::RTC_TURN_SECRET => '',
        ]);
        $this->assertFalse($service->turnAvailable());

        $this->setAppSettings([
            SettingKeys::RTC_TURN_URL => '',
            SettingKeys::RTC_TURN_SECRET => 'secret',
        ]);
        $this->assertFalse($service->turnAvailable());
    }

    public function test_leftover_static_credentials_are_reported_until_a_secret_replaces_them(): void
    {
        $service = app(RtcSettingsService::class);
        $this->setAppSettings([
            'rtc_turn_username' => 'legacy-user',
            'rtc_turn_credential' => 'legacy-pass',
        ]);

        $this->assertTrue($service->legacyStaticCredentialsPresent());

        $service->forgetLegacyStaticCredentials();

        $this->assertFalse($service->legacyStaticCredentialsPresent());
    }

    public function test_meet_max_peers_is_the_choice_capped_by_the_relay_tree(): void
    {
        $service = $this->serviceOnBuild('0.1.131');

        // No choice: the highest the switch allows.
        $this->setAppSettings([SettingKeys::MEET_MAX_PEERS => '', SettingKeys::MEET_RELAY_TREE => false]);
        $this->assertSame(8, $service->meetMaxPeers());
        $this->assertNull($service->storedMeetMaxPeers());
        $this->setAppSettings([SettingKeys::MEET_MAX_PEERS => 'many']);
        $this->assertSame(8, $service->meetMaxPeers());
        $this->setAppSettings([SettingKeys::MEET_MAX_PEERS => '', SettingKeys::MEET_RELAY_TREE => true]);
        $this->assertSame(12, $service->meetMaxPeers());
        $this->assertSame(12, $service->meetMaxPeersLimit());

        // A choice of 8 holds in both states.
        $this->setAppSettings([SettingKeys::MEET_MAX_PEERS => '8']);
        $this->assertSame(8, $service->meetMaxPeers());
        $this->setAppSettings([SettingKeys::MEET_RELAY_TREE => false]);
        $this->assertSame(8, $service->meetMaxPeers());

        // A choice of 12 drops to 8 while the tree is off and comes back with it.
        $this->setAppSettings([SettingKeys::MEET_MAX_PEERS => '12']);
        $this->assertSame(8, $service->meetMaxPeers());
        $this->assertSame(12, $service->storedMeetMaxPeers());
        $this->setAppSettings([SettingKeys::MEET_RELAY_TREE => true]);
        $this->assertSame(12, $service->meetMaxPeers());

        // Values stored before #2627 snap to 8 or 12.
        $this->setAppSettings([SettingKeys::MEET_MAX_PEERS => '6']);
        $this->assertSame(8, $service->meetMaxPeers());
        $this->setAppSettings([SettingKeys::MEET_MAX_PEERS => '10']);
        $this->assertSame(12, $service->meetMaxPeers());
        $this->setAppSettings([SettingKeys::MEET_MAX_PEERS => '15', SettingKeys::MEET_RELAY_TREE => false]);
        $this->assertSame(8, $service->meetMaxPeers());
    }

    public function test_a_build_with_video_frames_runs_the_relay_tree_and_allows_twelve(): void
    {
        $this->setAppSettings([SettingKeys::MEET_MAX_PEERS => '', SettingKeys::MEET_RELAY_TREE => false]);

        $edge = $this->serviceOnBuild('0.1.132-edge.57');
        $this->assertTrue($edge->videoFrames());
        $this->assertFalse($edge->relayTree());
        $this->assertTrue($edge->effectiveRelayTree());
        $this->assertSame(12, $edge->meetMaxPeers());
        $this->assertSame(
            ['maxVideoProfile' => 'p720', 'maxVideoProfileRelay' => 'p360', 'relayTree' => true, 'videoFrames' => true],
            $edge->videoLimits(),
        );

        $release = $this->serviceOnBuild('0.1.131');
        $this->assertFalse($release->videoFrames());
        $this->assertFalse($release->effectiveRelayTree());
        $this->assertSame(8, $release->meetMaxPeers());
        $this->assertFalse($release->videoLimits()['relayTree']);
        $this->assertFalse($release->videoLimits()['videoFrames']);
    }

    public function test_the_video_frames_gate_follows_the_build(): void
    {
        $this->assertFalse(MeetVideoFramesGate::RELEASED, 'frames are released by #2640, not before');
        $this->assertTrue((new MeetVideoFramesGate('0.1.132-edge.57', false, false))->enabled());
        $this->assertTrue((new MeetVideoFramesGate('0.0.0-dev', false, false))->enabled());
        $this->assertTrue((new MeetVideoFramesGate('0.1.131', true, false))->enabled());
        $this->assertTrue((new MeetVideoFramesGate('0.1.131', false, true))->enabled());
        $this->assertFalse((new MeetVideoFramesGate('0.1.131', false, false))->enabled());
        $this->assertFalse((new MeetVideoFramesGate('1.3.0-beta.1', false, false))->enabled());
        $this->assertFalse((new MeetVideoFramesGate('1.3.0-rc.1', false, false))->enabled());
    }

    public function test_normalize_meet_max_peers_stores_eight_twelve_or_nothing(): void
    {
        $this->assertSame('', RtcSettingsService::normalizeMeetMaxPeers(''));
        $this->assertSame('', RtcSettingsService::normalizeMeetMaxPeers(null));
        $this->assertSame('', RtcSettingsService::normalizeMeetMaxPeers('0'));
        $this->assertSame('', RtcSettingsService::normalizeMeetMaxPeers('ten'));
        $this->assertSame('8', RtcSettingsService::normalizeMeetMaxPeers(1));
        $this->assertSame('8', RtcSettingsService::normalizeMeetMaxPeers('8'));
        $this->assertSame('12', RtcSettingsService::normalizeMeetMaxPeers('9'));
        $this->assertSame('12', RtcSettingsService::normalizeMeetMaxPeers(12));
        $this->assertSame('12', RtcSettingsService::normalizeMeetMaxPeers(40));
    }

    public function test_max_video_profile_defaults_and_rejects_unknown_values(): void
    {
        $service = app(RtcSettingsService::class);

        $this->setAppSettings([SettingKeys::MEET_MAX_VIDEO_PROFILE => '']);
        $this->assertSame('p720', $service->maxVideoProfile());

        $this->setAppSettings([SettingKeys::MEET_MAX_VIDEO_PROFILE => 'p270']);
        $this->assertSame('p270', $service->maxVideoProfile());

        $this->setAppSettings([SettingKeys::MEET_MAX_VIDEO_PROFILE => 'p1080']);
        $this->assertSame('p720', $service->maxVideoProfile());

        $this->setAppSettings([SettingKeys::MEET_MAX_VIDEO_PROFILE => 'audio']);
        $this->assertSame('audio', $service->maxVideoProfile());
    }

    public function test_relay_video_profile_defaults_and_never_exceeds_the_instance_maximum(): void
    {
        $service = app(RtcSettingsService::class);

        $this->setAppSettings([
            SettingKeys::MEET_MAX_VIDEO_PROFILE => '',
            SettingKeys::MEET_MAX_VIDEO_PROFILE_RELAY => '',
        ]);
        $this->assertSame('p360', $service->maxVideoProfileRelay());

        $this->setAppSettings([
            SettingKeys::MEET_MAX_VIDEO_PROFILE => 'p720',
            SettingKeys::MEET_MAX_VIDEO_PROFILE_RELAY => 'p180',
        ]);
        $this->assertSame('p180', $service->maxVideoProfileRelay());

        // A relay ceiling above the instance maximum is pulled back down to it.
        $this->setAppSettings([
            SettingKeys::MEET_MAX_VIDEO_PROFILE => 'p270',
            SettingKeys::MEET_MAX_VIDEO_PROFILE_RELAY => 'p720',
        ]);
        $this->assertSame('p270', $service->maxVideoProfileRelay());

        $this->setAppSettings([
            SettingKeys::MEET_MAX_VIDEO_PROFILE => 'audio',
            SettingKeys::MEET_MAX_VIDEO_PROFILE_RELAY => 'p360',
        ]);
        $this->assertSame('audio', $service->maxVideoProfileRelay());
    }

    private function serviceOnBuild(string $version): RtcSettingsService
    {
        return new RtcSettingsService(new MeetVideoFramesGate($version, false, false));
    }
}
