<?php

declare(strict_types=1);

namespace Tests\Feature\Teams\Removal;

use App\Services\Settings\SettingKeys;
use Illuminate\Testing\TestResponse;
use Tests\Support\WgwDatabaseTestCase;

/**
 * #2887: the Meet signaling rooms of the Team channel and of the Project channel. C was in both
 * when removed: the next poll, signal, chat post and relay request are refused, and a fresh join
 * can only knock (the host decides), as for any outsider.
 */
final class MemberRemovalMeetSignalingTest extends WgwDatabaseTestCase
{
    use ReadsTeamContent;
    use TeamRemovalWorld;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setAppSettings([
            SettingKeys::RTC_TURN_URL => 'turn:relay.example.test:3478',
            SettingKeys::RTC_TURN_SECRET => 'north',
        ]);
    }

    public function test_c_is_refused_in_the_team_and_project_rooms_after_removal(): void
    {
        $this->seedContentBeforeC();
        $rooms = ['project channel' => $this->resource('channelId'), 'team channel' => $this->teamChannelId()];
        $this->addToTeam('fred');
        foreach ($rooms as $key => $room) {
            $this->join('bob', $room, 'peer-bob', 'Bob')->assertOk();
            $this->join('fred', $room, 'peer-fred', 'Fred')->assertOk();
            $this->asUser('fred')->getJson('/api/v1/rooms/'.$room.'/events?peerId=peer-fred')->assertOk();
            $this->asUser('fred')->postJson('/api/v1/rooms/'.$room.'/relay', ['peerId' => 'peer-fred', 'target' => '*', 'reason' => 'precheck'])->assertOk();
        }

        $this->removeFromTeam('fred');

        foreach ($rooms as $key => $room) {
            $this->assertSame(403, $this->asUser('fred')->getJson('/api/v1/rooms/'.$room.'/events?peerId=peer-fred')->status(), $key.' poll');
            $this->assertSame(403, $this->asUser('fred')->postJson('/api/v1/rooms/'.$room.'/events', ['from' => 'peer-fred', 'to' => 'peer-bob', 'type' => 'offer', 'payload' => ['sdp' => 'v=0']])->status(), $key.' signal');
            $this->assertSame(403, $this->asUser('fred')->postJson('/api/v1/rooms/'.$room.'/relay', ['peerId' => 'peer-fred', 'target' => '*', 'reason' => 'precheck'])->status(), $key.' relay');
            $this->assertSame(403, $this->asUser('fred')->postJson('/api/v1/rooms/'.$room.'/messages', ['from' => 'peer-fred', 'text' => 'still here?'])->status(), $key.' chat in the room');
            $this->assertSame(403, $this->join('fred', $room, 'peer-fred-2', 'Fred')->status(), $key.' direct join');
            $this->assertSame(404, $this->asUser('fred')->getJson('/api/v1/chat/channels/'.$room)->status(), $key.' channel');
            // A, still a member, is unaffected.
            $this->asUser('bob')->getJson('/api/v1/rooms/'.$room.'/events?peerId=peer-bob')->assertOk();
        }
    }

    private function teamChannelId(): string
    {
        foreach ((array) $this->asUser('dave')->getJson('/api/v1/chat/channels')->assertOk()->json('list') as $channel) {
            if (($channel['isDefault'] ?? false) === true && ($channel['groupSlug'] ?? null) === 't1') {
                return (string) $channel['id'];
            }
        }
        $this->fail('The Team has no default channel.');
    }

    private function join(string $user, string $room, string $peer, string $name): TestResponse
    {
        return $this->asUser($user)->postJson('/api/v1/rooms/'.$room.'/participants', ['peerId' => $peer, 'name' => $name]);
    }
}
