<?php

declare(strict_types=1);

namespace Tests\Feature\Meet;

use App\Services\Rtc\RtcSettingsService;
use App\Services\Settings\SettingKeys;
use Tests\Support\MeetTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

final class MeetRoomLimitsTest extends WgwDatabaseTestCase
{
    use MeetTestFixtures;

    private const KNOCK_PREFIX = '__wgw_knock__:';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpMeetFixtures();
    }

    public function test_without_the_relay_tree_a_call_lets_eight_in_and_turns_the_ninth_away(): void
    {
        $this->setAppSettings([SettingKeys::MEET_MAX_PEERS => '', SettingKeys::MEET_RELAY_TREE => false]);
        $this->assertSame(8, RtcSettingsService::MEET_MAX_PEERS_WITHOUT_RELAY_TREE);
        $this->joinPeers(8);

        $this->assertRoomFull('peer-9');
    }

    public function test_with_the_relay_tree_a_call_lets_twelve_in_and_turns_the_thirteenth_away(): void
    {
        $this->setAppSettings([SettingKeys::MEET_MAX_PEERS => '', SettingKeys::MEET_RELAY_TREE => true]);
        $this->assertSame(12, RtcSettingsService::MEET_MAX_PEERS_WITH_RELAY_TREE);
        $this->joinPeers(12);

        $this->assertRoomFull('peer-13');
    }

    public function test_a_choice_of_eight_holds_while_the_relay_tree_is_on(): void
    {
        $this->setAppSettings([SettingKeys::MEET_MAX_PEERS => '8', SettingKeys::MEET_RELAY_TREE => true]);
        $this->joinPeers(8);

        $this->assertRoomFull('peer-9');
    }

    public function test_a_choice_of_twelve_drops_to_eight_while_the_relay_tree_is_off(): void
    {
        $this->setAppSettings([SettingKeys::MEET_MAX_PEERS => '12', SettingKeys::MEET_RELAY_TREE => false]);
        $this->joinPeers(8);

        $this->assertRoomFull('peer-9');
    }

    public function test_a_choice_of_twelve_holds_while_the_relay_tree_is_on(): void
    {
        $this->setAppSettings([SettingKeys::MEET_MAX_PEERS => '12', SettingKeys::MEET_RELAY_TREE => true]);
        $this->joinPeers(12);

        $this->assertRoomFull('peer-13');
    }

    public function test_a_guest_who_reloads_gets_back_into_a_call_over_a_lowered_cap(): void
    {
        $this->setAppSettings([SettingKeys::MEET_MAX_PEERS => '', SettingKeys::MEET_RELAY_TREE => true]);
        $sessionKeys = $this->joinPeers(10);

        $this->setAppSettings([SettingKeys::MEET_RELAY_TREE => false]);
        $this->assertRoomFull('peer-11');

        // A reload: the leave beacon carries the old session key, then the new page joins
        // with a new peer id and no session key (the client keeps it in memory only).
        $this->deleteJson($this->meetRoomPath('/participants/peer-3'), ['sessionKey' => $sessionKeys[3]])
            ->assertOk();
        $this->postJson($this->meetRoomPath('/participants'), [
            'peerId' => 'peer-3-reloaded',
            'name' => 'Peer 3',
            'browserId' => $this->browserId(3),
        ])
            ->assertOk()
            ->assertJsonPath('rtc.limits.maxPeers', 8)
            ->assertJsonCount(9, 'peers');

        // Another browser never left, so it is a newcomer.
        $this->postJson($this->meetRoomPath('/participants'), [
            'peerId' => 'peer-other-browser',
            'name' => 'Other',
            'browserId' => $this->browserId(200),
        ])->assertStatus(409)->assertJsonPath('error', 'room_full');
        $this->assertRoomFull('peer-12');

        // Joining again from that browser replaces its own row, so the room stays at 9.
        $this->postJson($this->meetRoomPath('/participants'), [
            'peerId' => 'peer-3-again',
            'name' => 'Peer 3',
            'browserId' => $this->browserId(3),
        ])
            ->assertOk()
            ->assertJsonCount(9, 'peers');
    }

    public function test_a_team_member_who_reloads_gets_back_in_but_not_from_another_device(): void
    {
        $this->setAppSettings([SettingKeys::MEET_MAX_PEERS => '', SettingKeys::MEET_RELAY_TREE => true]);
        $token = $this->userBearerToken();
        $this->withBearer($token)->postJson($this->meetRoomPath('/participants'), [
            'peerId' => 'member-peer',
            'name' => 'Member',
            'browserId' => $this->browserId(100),
        ])->assertOk();
        $this->withoutBearer();
        $this->joinPeers(9);

        $this->setAppSettings([SettingKeys::MEET_RELAY_TREE => false]);
        $this->assertRoomFull('peer-10');

        $this->withBearer($token)->deleteJson($this->meetRoomPath('/participants/member-peer'))->assertOk();
        // The same account on another device is a newcomer.
        $this->withBearer($token)->postJson($this->meetRoomPath('/participants'), [
            'peerId' => 'member-phone',
            'name' => 'Member',
            'browserId' => $this->browserId(101),
        ])->assertStatus(409)->assertJsonPath('error', 'room_full');
        // The browser that left comes back.
        $this->withBearer($token)->postJson($this->meetRoomPath('/participants'), [
            'peerId' => 'member-peer-reloaded',
            'name' => 'Member',
            'browserId' => $this->browserId(100),
        ])
            ->assertOk()
            ->assertJsonPath('rtc.limits.maxPeers', 8);
        $this->withoutBearer();

        $this->assertRoomFull('peer-11');
    }

    public function test_a_rejoin_that_beats_its_own_leave_keeps_its_place(): void
    {
        $this->setAppSettings([SettingKeys::MEET_MAX_PEERS => '', SettingKeys::MEET_RELAY_TREE => true]);
        $sessionKeys = $this->joinPeers(10);
        $this->setAppSettings([SettingKeys::MEET_RELAY_TREE => false]);

        // The new page joins before the old page's leave lands: its browser's old row is replaced.
        $this->postJson($this->meetRoomPath('/participants'), [
            'peerId' => 'peer-5-reloaded',
            'name' => 'Peer 5',
            'sessionKey' => $sessionKeys[5],
            'browserId' => $this->browserId(5),
        ])->assertOk()->assertJsonCount(9, 'peers');
        $this->deleteJson($this->meetRoomPath('/participants/peer-5'), ['sessionKey' => $sessionKeys[5]])
            ->assertOk();

        $this->assertRoomFull('peer-11');
    }

    /**
     * Peers peer-1 … peer-N join; each join must succeed.
     *
     * @return array<int, string> each guest's session key, by peer number
     */
    private function joinPeers(int $count): array
    {
        $sessionKeys = [];
        for ($i = 1; $i <= $count; $i++) {
            $sessionKeys[$i] = (string) $this->postJson($this->meetRoomPath('/participants'), [
                'peerId' => "peer-{$i}",
                'name' => "Peer {$i}",
                'browserId' => $this->browserId($i),
            ])->assertOk()->json('sessionKey');
        }

        return $sessionKeys;
    }

    /** A stable browser id per peer number, as the client keeps it in localStorage. */
    private function browserId(int $i): string
    {
        return md5("browser-{$i}");
    }

    private function assertRoomFull(string $peerId): void
    {
        $this->postJson($this->meetRoomPath('/participants'), [
            'peerId' => $peerId,
            'name' => 'One too many',
        ])
            ->assertStatus(409)
            ->assertExactJson(['error' => 'room_full', 'code' => 'room_full']);
    }

    public function test_knock_on_empty_room_returns_not_active(): void
    {
        $this->postJson($this->meetRoomPath('/participants'), [
            'peerId' => 'knock-peer',
            'name' => self::KNOCK_PREFIX.'Waiting Guest',
        ])
            ->assertNotFound()
            ->assertExactJson(['error' => 'room_not_active', 'code' => 'room_not_active']);
    }

    public function test_knock_join_succeeds_when_host_is_present(): void
    {
        $this->guestJoin('host-peer', 'Host');

        $this->postJson($this->meetRoomPath('/participants'), [
            'peerId' => 'knock-peer',
            'name' => self::KNOCK_PREFIX.'Waiting Guest',
        ])
            ->assertOk()
            ->assertJsonStructure(['sessionKey', 'peers']);
    }

    public function test_knock_alone_does_not_make_room_active(): void
    {
        $this->reserveMeetRoom()->assertCreated();

        // A reserved code rejects a direct guest join. The host is the
        // member who reserved the room; only their presence counts as active.
        $this->postJson($this->meetRoomPath('/participants'), [
            'peerId' => 'host-peer',
            'name' => 'Host',
        ])->assertOk();

        $this->withoutBearer()->postJson($this->meetRoomPath('/participants'), [
            'peerId' => 'knock-peer',
            'name' => self::KNOCK_PREFIX.'Waiting Guest',
        ])->assertOk();

        $this->getJson($this->meetStatusPath())
            ->assertOk()
            ->assertJson(['active' => true]);

        $this->withBearer($this->userBearerToken())
            ->deleteJson($this->meetRoomPath('/participants/host-peer'))
            ->assertOk();

        $this->withoutBearer()
            ->getJson($this->meetStatusPath())
            ->assertOk()
            ->assertJson(['active' => false]);
    }
}
