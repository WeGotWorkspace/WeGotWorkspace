<?php

declare(strict_types=1);

namespace Tests\Feature\Teams\Removal;

use App\Models\CollabPeer;
use Illuminate\Testing\TestResponse;
use Tests\Support\RoomTestHelper;
use Tests\Support\WgwDatabaseTestCase;

/**
 * #2887: the rooms C was in when removed. Collab rooms (a Project document, a Project note,
 * a Project task) and the signaling of the Team's channel: joining, polling, sending and the
 * relay are refused once C left the Team, and C's peers are gone from the room.
 */
final class MemberRemovalLiveRoomsTest extends WgwDatabaseTestCase
{
    use ReadsTeamContent;
    use TeamRemovalWorld;

    /** @var array<string, string> room key => room id */
    private array $rooms = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->seedContentBeforeC();
        $taskRoom = (string) $this->asUser('bob')->getJson('/api/v1/tasks/items/'.rawurlencode($this->made['task']).'/text')->assertOk()->json('room');
        $this->rooms = [
            'document' => RoomTestHelper::fileRoomId('/groups/t1/Launch/plan.md'),
            'note' => RoomTestHelper::fileRoomId($this->made['note']),
            'task' => RoomTestHelper::fileRoomId($taskRoom),
        ];
    }

    public function test_c_joins_the_rooms_as_a_member_and_is_refused_in_all_of_them_after_removal(): void
    {
        $this->assertSame([], $this->joinAll('fred'), 'before joining the Team, C is refused in every room');
        $this->addToTeam('fred');
        $peers = [];
        foreach ($this->rooms as $key => $room) {
            $peers[$key] = (string) $this->join('fred', $room)->assertOk()->json('peerId');
            $this->poll('fred', $room, $peers[$key])->assertOk();
        }
        $bobPeer = (string) $this->join('bob', $this->rooms['document'])->assertOk()->json('peerId');

        $this->removeFromTeam('fred');

        foreach ($this->rooms as $key => $room) {
            $this->assertForbidden($this->poll('fred', $room, $peers[$key]), $key.' poll');
            $this->assertForbidden($this->join('fred', $room), $key.' join');
            $this->assertForbidden($this->relay('fred', $room, $peers[$key]), $key.' relay');
            $this->assertForbidden($this->send('fred', $room, $peers[$key], $bobPeer), $key.' send');
        }
        $this->assertSame(0, CollabPeer::query()->where('owner_user', 'u:fred')->count(), 'no peer of C is left in any room');
        $this->poll('bob', $this->rooms['document'], $bobPeer)->assertOk();
        $this->assertSame([], array_values(array_filter(
            (array) $this->poll('bob', $this->rooms['document'], $bobPeer)->json('peers'),
            static fn (array $peer): bool => ($peer['user'] ?? null) === 'fred',
        )), 'C is not in the roster that A sees');
    }

    public function test_the_rooms_end_for_everyone_when_the_team_is_deleted(): void
    {
        $peers = [];
        foreach (['bob', 'dave'] as $user) {
            foreach ($this->rooms as $key => $room) {
                $peers[$user][$key] = (string) $this->join($user, $room)->assertOk()->json('peerId');
            }
        }

        $this->asUser('alice')->deleteJson('/api/v1/admin/groups/t1')->assertOk();

        foreach (['bob', 'dave'] as $user) {
            foreach ($this->rooms as $key => $room) {
                $this->assertForbidden($this->poll($user, $room, $peers[$user][$key]), $user.' '.$key.' poll');
                $this->assertForbidden($this->join($user, $room), $user.' '.$key.' join');
            }
        }
    }

    /** @return list<string> the rooms $user was let into */
    private function joinAll(string $user): array
    {
        return array_keys(array_filter($this->rooms, fn (string $room): bool => $this->join($user, $room)->status() === 200));
    }

    private function join(string $user, string $room): TestResponse
    {
        return $this->asUser($user)->postJson('/api/v1/rooms/'.$room.'/participants', ['name' => ucfirst($user)]);
    }

    private function poll(string $user, string $room, string $peer): TestResponse
    {
        return $this->asUser($user)->getJson('/api/v1/rooms/'.$room.'/events?peerId='.$peer.'&since=0');
    }

    private function relay(string $user, string $room, string $peer): TestResponse
    {
        return $this->asUser($user)->postJson('/api/v1/rooms/'.$room.'/relay', ['peerId' => $peer, 'target' => '*', 'reason' => 'precheck']);
    }

    private function send(string $user, string $room, string $from, string $to): TestResponse
    {
        return $this->asUser($user)->postJson('/api/v1/rooms/'.$room.'/events', [
            'peerId' => $from, 'to' => $to, 'type' => 'offer', 'payload' => ['type' => 'offer', 'sdp' => 'v=0'],
        ]);
    }

    private function assertForbidden(TestResponse $response, string $what): void
    {
        $this->assertSame(403, $response->status(), $what.': '.$response->getContent());
    }
}
