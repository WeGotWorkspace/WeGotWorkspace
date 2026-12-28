<?php

declare(strict_types=1);

namespace Tests\Feature\Meet;

use App\Services\Auth\AuthTokenService;
use App\Services\Settings\SettingKeys;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;
use Tests\Feature\Projects\ProjectsWorld;
use Tests\Support\FederationHostFixtures;
use Tests\Support\GuestTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Epic #2841 chunk E: Meet in the Project channel. A Project collaborator joins the Project
 * channel's call as a signed-in member: directly, with TURN and the call chat. Every other
 * channel and every DM refuses an invited guest outright, the knock included, so no member
 * admits them into a Team conversation by accident. A federated collaborator is not external
 * per user (#2840 `ExternalUserGate`); elsewhere they are a signed-in non-member like a local
 * one, so they never join directly or read the room.
 *
 * World ({@see ProjectsWorld}): bob is team admin of t1, dave a member of t1, carol in t2.
 *
 * @internal
 */
final class ProjectCollaboratorMeetTest extends WgwDatabaseTestCase
{
    use FederationHostFixtures;
    use GuestTestFixtures;
    use ProjectsWorld;

    private const KNOCK_PREFIX = '__wgw_knock__:';

    private const REFUSED = ['error' => 'forbidden', 'code' => 'forbidden', 'message' => 'Invited guests join only conversations of a Project they belong to.'];

    private string $guest;

    private string $federated;

    private string $projectChannel;

    private string $projectId;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpFederationHost();
        $this->setAppSettings([
            SettingKeys::RTC_TURN_URL => 'turn:relay.example.org:3478',
            SettingKeys::RTC_TURN_SECRET => 'north',
        ]);
        $this->guest = $this->seedGuest()->username;
        $this->federated = $this->federatedPerson($this->approvedPartner())->username;

        $project = $this->createProject('bob', 't1', 'Launch');
        $this->projectChannel = (string) $project['resources']['channelId'];
        foreach ([$this->guest, $this->federated] as $collaborator) {
            $this->asUser('bob')->postJson('/api/v1/projects/'.$project['id'].'/collaborators', ['username' => $collaborator])->assertCreated();
        }
        $this->projectId = (string) $project['id'];
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_collaborators_join_the_project_channel_call_like_members(): void
    {
        $this->join('dave', $this->projectChannel, 'peer-dave')->assertOk();
        $join = $this->join($this->guest, $this->projectChannel, 'peer-guest')->assertOk();
        $this->assertNull($join->json('sessionKey'));
        $this->assertSame(['peer-dave'], array_column($join->json('peers'), 'id'));
        $this->join($this->federated, $this->projectChannel, 'peer-fed')->assertOk();

        $this->sendChat('dave', $this->projectChannel, 'peer-dave', 'kick-off at ten')->assertNoContent();
        $this->as($this->guest)->getJson('/api/v1/rooms/'.$this->projectChannel.'/events?peerId=peer-guest')
            ->assertOk()->assertJsonPath('messages.0.payload.text', 'kick-off at ten');
        $this->sendChat($this->guest, $this->projectChannel, 'peer-guest', 'see you there')->assertNoContent();

        $relay = $this->as($this->guest)->postJson('/api/v1/rooms/'.$this->projectChannel.'/relay', [
            'peerId' => 'peer-guest',
            'target' => 'peer-dave',
            'reason' => 'failed',
        ])->assertOk();
        $this->assertSame(['turn:relay.example.org:3478'], $relay->json('turn.urls'));
    }

    public function test_collaborator_cannot_join_a_team_channel_outside_the_project(): void
    {
        $teamChannel = (string) $this->asUser('bob')->postJson('/api/v1/chat/channels', [
            'name' => 'General', 'kind' => 'channel', 'groupSlug' => 't1',
        ])->assertCreated()->json('id');
        $otherProject = (string) $this->createProject('bob', 't1', 'Payroll')['resources']['channelId'];

        foreach ([$teamChannel, $otherProject] as $room) {
            $this->join('dave', $room, 'peer-dave')->assertOk();
            $this->sendChat('dave', $room, 'peer-dave', 'payroll is on Friday')->assertNoContent();

            // An invited guest is refused outright, the knock included.
            $this->join($this->guest, $room, 'peer-guest')->assertForbidden()->assertProblem(...self::REFUSED);
            $this->join($this->guest, $room, 'peer-guest', self::KNOCK_PREFIX.'Gina')->assertForbidden()->assertProblem(...self::REFUSED);
            $this->as($this->guest)->getJson('/api/v1/rooms/'.$room.'/events?peerId=peer-guest')
                ->assertForbidden()->assertDontSee('payroll is on Friday');

            // A federated collaborator is a signed-in non-member here, like a local one: no
            // direct join and nothing to read; only a member's explicit admit lets them in.
            $this->join($this->federated, $room, 'peer-fed')->assertForbidden()->assertJsonPath('code', 'knock_required');
            $this->as($this->federated)->getJson('/api/v1/rooms/'.$room.'/events?peerId=peer-fed')
                ->assertNotFound()->assertJsonPath('code', 'unknown_peer')->assertDontSee('payroll is on Friday');
        }

        // A plain non-member of the Team keeps today's knock path.
        $this->join('carol', $teamChannel, 'peer-carol', self::KNOCK_PREFIX.'Carol')->assertOk();
    }

    public function test_a_collaborator_never_enters_a_dm_room(): void
    {
        $dm = (string) $this->asUser('dave')->postJson('/api/v1/chat/dms', ['principal' => 'bob'])->assertOk()->json('id');
        $this->join('dave', $dm, 'peer-dave')->assertOk();

        $this->join($this->guest, $dm, 'peer-guest')->assertForbidden()->assertProblem(...self::REFUSED);
        $this->join($this->guest, $dm, 'peer-guest', self::KNOCK_PREFIX.'Gina')->assertForbidden()->assertProblem(...self::REFUSED);
    }

    public function test_a_removed_collaborator_is_out_of_the_call_at_the_next_poll(): void
    {
        $this->join($this->guest, $this->projectChannel, 'peer-guest')->assertOk();
        $this->asUser('bob')->deleteJson('/api/v1/projects/'.$this->projectId.'/collaborators/'.$this->guest)->assertSuccessful();

        $this->as($this->guest)->getJson('/api/v1/rooms/'.$this->projectChannel.'/events?peerId=peer-guest')->assertForbidden();
        $this->join($this->guest, $this->projectChannel, 'peer-guest', self::KNOCK_PREFIX.'Gina')->assertForbidden()->assertProblem(...self::REFUSED);
    }

    /** @return TestResponse<Response> */
    private function join(string $username, string $room, string $peerId, ?string $name = null): TestResponse
    {
        return $this->as($username)->postJson('/api/v1/rooms/'.$room.'/participants', [
            'peerId' => $peerId,
            'name' => $name ?? ucfirst($username),
        ]);
    }

    /** @return TestResponse<Response> */
    private function sendChat(string $username, string $room, string $fromPeer, string $text): TestResponse
    {
        return $this->as($username)->postJson('/api/v1/rooms/'.$room.'/messages', [
            'from' => $fromPeer,
            'text' => $text,
        ]);
    }

    private function as(string $username): static
    {
        return $this->withBearer((string) $this->app->make(AuthTokenService::class)->issueForUsername($username)['access_token']);
    }
}
