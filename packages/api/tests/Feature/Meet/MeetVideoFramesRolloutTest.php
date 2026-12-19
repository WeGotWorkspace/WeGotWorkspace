<?php

declare(strict_types=1);

namespace Tests\Feature\Meet;

use App\Services\Settings\SettingKeys;
use Illuminate\Testing\TestResponse;
use Tests\Support\MeetTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Video frames roll out by build, not by an admin setting (#2630, #2634): edge and
 * development builds get frames and the relay tree, and with it a cap of 12.
 */
final class MeetVideoFramesRolloutTest extends WgwDatabaseTestCase
{
    use MeetTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpMeetFixtures();
        $this->setAppSettings([SettingKeys::MEET_MAX_PEERS => '', SettingKeys::MEET_RELAY_TREE => false]);
    }

    public function test_an_edge_build_serves_frames_and_the_relay_tree_without_the_switch(): void
    {
        $this->pinMeetBuild('0.1.132-edge.57');

        $this->assertJoinLimits(videoFrames: true, relayTree: true, maxPeers: 12);
    }

    public function test_an_edge_build_lets_twelve_in_and_turns_the_thirteenth_away(): void
    {
        $this->pinMeetBuild('0.1.132-edge.57');

        for ($i = 1; $i <= 12; $i++) {
            $this->join("peer-{$i}")->assertOk();
        }
        $this->join('peer-13')->assertStatus(409)->assertJsonPath('code', 'room_full');
    }

    public function test_a_release_build_with_the_switch_off_serves_no_frames_and_twelve(): void
    {
        $this->pinMeetBuild('0.1.131');

        $this->assertJoinLimits(videoFrames: false, relayTree: false, maxPeers: 12);
    }

    public function test_a_beta_build_serves_no_frames(): void
    {
        $this->pinMeetBuild('1.3.0-beta.1');

        $this->assertJoinLimits(videoFrames: false, relayTree: false, maxPeers: 12);
    }

    public function test_a_release_build_with_the_switch_on_serves_the_tree_and_twelve_but_no_frames(): void
    {
        $this->pinMeetBuild('0.1.131');
        $this->setAppSettings([SettingKeys::MEET_RELAY_TREE => true]);

        $this->assertJoinLimits(videoFrames: false, relayTree: true, maxPeers: 12);
    }

    public function test_a_development_build_without_a_version_file_serves_frames(): void
    {
        $this->pinMeetBuild('0.0.0-dev');

        $this->assertJoinLimits(videoFrames: true, relayTree: true, maxPeers: 12);
    }

    public function test_a_local_environment_serves_frames_even_with_a_release_version_file(): void
    {
        // A development checkout carries the monorepo VERSION, a release number.
        $this->pinMeetBuild('0.1.131', localEnvironment: true);

        $this->assertJoinLimits(videoFrames: true, relayTree: true, maxPeers: 12);
    }

    public function test_once_released_every_build_serves_frames(): void
    {
        $this->pinMeetBuild('0.1.131', released: true);

        $this->assertJoinLimits(videoFrames: true, relayTree: true, maxPeers: 12);
    }

    public function test_a_stored_choice_of_eight_reads_as_twelve_on_an_edge_build(): void
    {
        $this->pinMeetBuild('0.1.132-edge.57');
        $this->setAppSettings([SettingKeys::MEET_MAX_PEERS => '8']);

        $this->assertJoinLimits(videoFrames: true, relayTree: true, maxPeers: 12);
    }

    public function test_admin_state_still_shows_the_stored_switch_on_an_edge_build(): void
    {
        // The served tree follows the build; the admin row shows what is stored.
        $this->pinMeetBuild('0.1.132-edge.57');

        $this->withBearer($this->adminBearerToken())
            ->getJson('/api/v1/admin/state')
            ->assertOk()
            ->assertJsonPath('rtc.relayTree', false);
    }

    private function assertJoinLimits(bool $videoFrames, bool $relayTree, int $maxPeers): void
    {
        $this->join('alice-peer')
            ->assertOk()
            ->assertJsonPath('rtc.limits.videoFrames', $videoFrames)
            ->assertJsonPath('rtc.limits.relayTree', $relayTree)
            ->assertJsonPath('rtc.limits.maxPeers', $maxPeers);
    }

    private function join(string $peerId): TestResponse
    {
        return $this->postJson($this->meetRoomPath('/participants'), [
            'peerId' => $peerId,
            'name' => $peerId,
            'browserId' => md5($peerId),
        ]);
    }
}
