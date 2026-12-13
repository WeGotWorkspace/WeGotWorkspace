<?php

declare(strict_types=1);

namespace Tests\Feature\Projects;

use App\Models\Notification;
use App\Models\ProjectResource;
use App\Services\Auth\AuthTokenService;
use App\Services\Calendars\CalendarSchedulingReach;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Notify\ChatMentionedNotify;
use App\Services\Projects\ProjectKind;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;
use Tests\Support\FederationHostFixtures;
use Tests\Support\GuestTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Epic #2841 chunk C: who a Project collaborator sees, and who sees them. Inside the Project's
 * items both sides pick from the Project audience (the Team's members plus the Project's
 * collaborators). Team-wide surfaces never show a collaborator. One test per surface.
 *
 * World ({@see ProjectsWorld}): bob is team admin of t1, dave a member of t1, carol in t2.
 *
 * @internal
 */
final class ProjectCollaboratorAudienceTest extends WgwDatabaseTestCase
{
    use FederationHostFixtures;
    use GuestTestFixtures;
    use ProjectsWorld;

    private const ULID = '01JZ0000000000000000000002';

    private string $guest;

    /** @var array<string, mixed> */
    private array $project;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpFederationHost();
        $this->guest = $this->seedGuest()->username;
        $this->project = $this->createProject('bob', 't1', 'Launch');
        $this->asUser('bob')->postJson('/api/v1/projects/'.$this->project['id'].'/collaborators', ['username' => $this->guest])->assertCreated();
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    // Pickers inside the Project, both sides.

    public function test_the_project_people_list_is_the_team_plus_the_collaborators_for_both_sides(): void
    {
        foreach (['dave', $this->guest] as $viewer) {
            $list = $this->as($viewer)->getJson('/api/v1/projects/'.$this->project['id'].'/people')->assertOk()->json('list');
            $this->assertSame(['bob', 'dave', $this->guest], $this->usernames($list), $viewer);
            $this->assertSame(['bob' => 'local', 'dave' => 'local', $this->guest => 'guest'], array_column($list, 'origin', 'username'));
            $this->assertNull(array_column($list, 'email', 'username')[$this->guest], 'a guest has no calendar address');
        }
        $this->as('carol')->getJson('/api/v1/projects/'.$this->project['id'].'/people')->assertNotFound();
    }

    public function test_the_task_assignee_picker_shows_the_project_audience_to_both_sides(): void
    {
        $listId = $this->resources()['taskListId'];

        $this->assertSame(['bob', 'dave', $this->guest], $this->sorted($this->members('dave', $listId)));
        $this->assertSame(['bob', 'dave', $this->guest], $this->sorted($this->members($this->guest, $listId)));
    }

    public function test_a_member_assigns_a_collaborator_and_a_collaborator_assigns_a_member(): void
    {
        $listId = $this->resources()['taskListId'];

        $this->as('dave')->postJson('/api/v1/tasks/items', [
            'taskListIds' => [$listId => true],
            'title' => 'Outside help',
            'participants' => ['u:'.$this->guest => ['@type' => 'Participant', 'roles' => ['attendee']]],
        ])->assertCreated()->assertJsonPath('participants.u:'.$this->guest.'.username', $this->guest);
        $this->as($this->guest)->postJson('/api/v1/tasks/items', [
            'taskListIds' => [$listId => true],
            'title' => 'Inside help',
            'participants' => ['u:dave' => ['@type' => 'Participant', 'roles' => ['attendee']]],
        ])->assertCreated()->assertJsonPath('participants.u:dave.username', 'dave');
    }

    public function test_the_channel_roster_and_mentions_include_the_collaborator(): void
    {
        $channelId = $this->resources()['channelId'];

        $members = $this->as('dave')->getJson('/api/v1/chat/channels/'.$channelId)->assertOk()->json('members');
        $this->assertContains($this->guest, $members);

        $this->as('dave')->postJson('/api/v1/chat/channels/'.$channelId.'/messages', [
            'id' => self::ULID,
            'body' => '@Guest have a look',
            'mentions' => [['id' => $this->guest, 'displayName' => 'Guest']],
        ])->assertCreated();
        $this->assertSame(1, Notification::query()->where('principal', $this->guest)->where('action', ChatMentionedNotify::ACTION)->count());
    }

    // Team-wide surfaces never show a collaborator.

    public function test_the_team_member_list_leaves_the_collaborator_out(): void
    {
        $this->assertNotContains($this->guest, $this->usernames($this->jmap('dave', 'TeamMember/get', ['ids' => null])['list'] ?? []));
        // Externals do not get the Team capability at all.
        $this->as($this->guest)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::AVAILABILITY],
            'methodCalls' => [['TeamMember/get', ['accountId' => $this->guest, 'ids' => null], 'c0']],
        ])->assertStatus(Response::HTTP_BAD_REQUEST)->assertJsonPath('type', 'urn:ietf:params:jmap:error:unknownCapability');
    }

    public function test_the_dm_rail_and_invitee_list_leave_the_collaborator_out(): void
    {
        $this->assertNotContains($this->guest, $this->usernames($this->as('dave')->getJson('/api/v1/calendars/scheduling/invitees')->assertOk()->json('list')));
        $this->as('dave')->postJson('/api/v1/chat/channels', ['kind' => 'dm', 'shareWith' => [$this->guest => ['mayRead' => true, 'mayWrite' => true]]])
            ->assertStatus(Response::HTTP_BAD_REQUEST);
    }

    public function test_availability_leaves_the_collaborator_out(): void
    {
        $result = $this->jmap('dave', 'TeamMember/getAvailability', [
            'ids' => [$this->guest],
            'utcStart' => '2030-03-04T00:00:00Z',
            'utcEnd' => '2030-03-11T00:00:00Z',
        ]);
        $this->assertSame([$this->guest], $result['notFound'] ?? []);
    }

    public function test_itip_between_a_member_and_a_collaborator_is_local_on_the_project_calendar_only(): void
    {
        $reach = $this->app->make(CalendarSchedulingReach::class);
        $calendarId = (int) ProjectResource::query()
            ->where('project_id', $this->project['id'])
            ->where('kind', ProjectKind::Calendar->value)
            ->value('locator');

        foreach (['REQUEST', 'CANCEL', 'REPLY'] as $method) {
            $this->assertTrue($reach->deliversLocally($this->guest, 'dave', $method, $calendarId), 'collaborator to member: '.$method);
            $this->assertTrue($reach->deliversLocally('dave', $this->guest, $method, $calendarId), 'member to collaborator: '.$method);
            $this->assertFalse($reach->deliversLocally($this->guest, 'dave', $method), 'no calendar: '.$method);
            $this->assertFalse($reach->deliversLocally($this->guest, 'dave', $method, $calendarId + 1000), 'another calendar: '.$method);
            $this->assertFalse($reach->deliversLocally($this->guest, 'carol', $method, $calendarId), 'carol is not in the Project: '.$method);
        }
        $this->assertTrue($reach->mayCanonicalise($this->guest, 'dave', $calendarId));
        $this->assertFalse($reach->mayCanonicalise($this->guest, 'dave'));
    }

    public function test_the_team_presence_room_refuses_the_collaborator(): void
    {
        $this->as($this->guest)->postJson('/api/v1/rooms/p_groups.t1/participants', ['name' => 'Guest'])->assertForbidden();
    }

    /** @return array<string, string> */
    private function resources(): array
    {
        /** @var array<string, string> */
        return $this->project['resources'];
    }

    /** @return list<string> */
    private function members(string $viewer, string $listId): array
    {
        return $this->usernames($this->as($viewer)->getJson('/api/v1/tasks/tasklists/'.$listId.'/members')->assertOk()->json('list'));
    }

    /**
     * @param  list<array<string, mixed>>|null  $list
     * @return list<string>
     */
    private function usernames(?array $list): array
    {
        return array_values(array_map(static fn (array $row): string => (string) ($row['username'] ?? $row['id'] ?? ''), $list ?? []));
    }

    /**
     * @param  list<string>  $usernames
     * @return list<string>
     */
    private function sorted(array $usernames): array
    {
        sort($usernames);

        return $usernames;
    }

    private function as(string $username): static
    {
        return $this->withBearer((string) $this->app->make(AuthTokenService::class)->issueForUsername($username)['access_token']);
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function jmap(string $username, string $method, array $args): array
    {
        /** @var TestResponse<Response> $response */
        $response = $this->as($username)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::AVAILABILITY],
            'methodCalls' => [[$method, ['accountId' => $username, ...$args], 'c0']],
        ]);
        $this->assertSame(200, $response->status(), (string) $response->getContent());
        $this->assertSame($method, $response->json('methodResponses.0.0'), (string) $response->getContent());

        return (array) $response->json('methodResponses.0.1');
    }
}
