<?php

declare(strict_types=1);

namespace Tests\Feature\Principal;

use App\Models\PrincipalPeer;
use App\Services\Auth\AuthTokenService;
use App\Services\Principal\PrincipalSignalingService;
use App\Services\Settings\SettingKeys;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;
use Tests\Feature\Projects\ProjectsWorld;
use Tests\Support\FederationHostFixtures;
use Tests\Support\GuestTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Epic #2841 chunk D-api: the Project presence room `projects.{id}`. It exists only while the
 * Project has a collaborator, and then admits the Team's members and the Project's
 * collaborators. Everyone else, and everyone once the last collaborator is gone, gets the
 * answer an unknown room gets. Access is checked on every request, so losing it drops the peer.
 *
 * World ({@see ProjectsWorld}): bob is team admin of t1, dave a member of t1, carol in t2.
 *
 * @internal
 */
final class ProjectRoomAccessTest extends WgwDatabaseTestCase
{
    use FederationHostFixtures;
    use GuestTestFixtures;
    use ProjectsWorld;

    private const REFUSED = ['error' => 'forbidden', 'code' => 'forbidden', 'message' => 'You do not have access to this presence room.'];

    private string $guest;

    /** @var array<string, mixed> */
    private array $project;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpFederationHost();
        $this->setAppSettings([
            SettingKeys::RTC_TURN_URL => 'turn:relay.example.org:3478',
            SettingKeys::RTC_TURN_SECRET => 'north',
        ]);
        $this->guest = $this->seedGuest()->username;
        $this->project = $this->createProject('bob', 't1', 'Launch');
        $this->asUser('bob')->postJson('/api/v1/projects/'.$this->project['id'].'/collaborators', ['username' => $this->guest])->assertCreated();
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_members_and_collaborators_share_the_project_room(): void
    {
        $davePeer = $this->join('dave');
        $guestPeer = $this->join($this->guest);

        $roster = array_column($this->poll('dave', $davePeer)->assertOk()->json('peers'), 'id');
        $this->assertContains($guestPeer, $roster);
        $this->send($this->guest, $guestPeer, $davePeer)->assertOk();
    }

    public function test_the_project_tells_members_and_collaborators_whether_it_has_a_room(): void
    {
        $other = $this->createProject('bob', 't1', 'Inside only');

        foreach (['dave', $this->guest] as $username) {
            $this->as($username)->getJson('/api/v1/projects/'.$this->project['id'])->assertOk()->assertJsonPath('hasCollaborators', true);
        }
        $this->as('dave')->getJson('/api/v1/projects/'.$other['id'])->assertOk()->assertJsonPath('hasCollaborators', false);

        $this->asUser('bob')->deleteJson('/api/v1/projects/'.$this->project['id'].'/collaborators/'.$this->guest)->assertSuccessful();
        $this->as('dave')->getJson('/api/v1/projects/'.$this->project['id'])->assertOk()->assertJsonPath('hasCollaborators', false);
    }

    public function test_outsiders_get_the_unknown_room_answer(): void
    {
        $this->joinResponse('carol')->assertForbidden()->assertProblem(...self::REFUSED);
        $this->joinResponse('alice')->assertForbidden()->assertProblem(...self::REFUSED);
        $this->configuration('carol', $this->roomId())->assertForbidden()->assertProblem(...self::REFUSED);
        $this->configuration('carol', 'p_projects.01jz0000000000000000000000')->assertForbidden()->assertProblem(...self::REFUSED);
    }

    public function test_a_project_without_collaborators_has_no_room(): void
    {
        $other = $this->createProject('bob', 't1', 'Inside only');

        $this->configuration('dave', 'p_projects.'.$other['id'])->assertForbidden()->assertProblem(...self::REFUSED);
    }

    public function test_removing_the_collaborator_drops_their_peer_at_once(): void
    {
        $davePeer = $this->join('dave');
        $this->join($this->guest);

        $this->asUser('bob')->deleteJson('/api/v1/projects/'.$this->project['id'].'/collaborators/'.$this->guest)->assertSuccessful();

        $this->assertSame(0, PrincipalPeer::query()->where('owner_user', 'u:'.$this->guest)->count());
        // The last collaborator is gone, so the room is gone for members too.
        $this->poll('dave', $davePeer)->assertForbidden()->assertProblem(...self::REFUSED);
    }

    public function test_a_collaborator_of_an_archived_project_is_dropped_at_the_next_poll(): void
    {
        $guestPeer = $this->join($this->guest);
        $this->asUser('bob')->postJson('/api/v1/projects/'.$this->project['id'].'/archive')->assertOk();

        $this->poll($this->guest, $guestPeer)->assertForbidden()->assertProblem(...self::REFUSED);
    }

    public function test_turn_credentials_work_for_a_collaborator_as_for_a_member(): void
    {
        foreach (['dave', $this->guest] as $username) {
            $peer = $this->join($username);
            $this->relay($username, $peer)->assertOk();
        }
    }

    public function test_the_push_heartbeat_recheck_follows_access(): void
    {
        $signaling = $this->app->make(PrincipalSignalingService::class);
        $this->assertTrue($signaling->recheckForPushHeartbeat($this->guest, $this->room()));
        $this->assertFalse($signaling->recheckForPushHeartbeat('carol', $this->room()));
    }

    private function room(): string
    {
        return 'projects.'.$this->project['id'];
    }

    private function roomId(): string
    {
        return 'p_'.$this->room();
    }

    private function joinResponse(string $username): TestResponse
    {
        return $this->as($username)->postJson('/api/v1/rooms/'.$this->roomId().'/participants', ['name' => ucfirst($username)]);
    }

    private function join(string $username): string
    {
        return (string) $this->joinResponse($username)->assertOk()->json('peerId');
    }

    /** @return TestResponse<Response> */
    private function poll(string $username, string $peerId): TestResponse
    {
        return $this->as($username)->getJson('/api/v1/rooms/'.$this->roomId().'/events?peerId='.$peerId.'&since=0');
    }

    /** @return TestResponse<Response> */
    private function send(string $username, string $from, string $to): TestResponse
    {
        return $this->as($username)->postJson('/api/v1/rooms/'.$this->roomId().'/events', [
            'peerId' => $from,
            'to' => $to,
            'type' => 'offer',
            'payload' => ['type' => 'offer', 'sdp' => 'v=0'],
        ]);
    }

    /** @return TestResponse<Response> */
    private function relay(string $username, string $peerId): TestResponse
    {
        return $this->as($username)->postJson('/api/v1/rooms/'.$this->roomId().'/relay', [
            'peerId' => $peerId,
            'target' => '*',
            'reason' => 'precheck',
        ]);
    }

    /** @return TestResponse<Response> */
    private function configuration(string $username, string $roomId): TestResponse
    {
        return $this->as($username)->getJson('/api/v1/rooms/'.$roomId.'/configuration');
    }

    private function as(string $username): static
    {
        return $this->withBearer((string) $this->app->make(AuthTokenService::class)->issueForUsername($username)['access_token']);
    }
}
