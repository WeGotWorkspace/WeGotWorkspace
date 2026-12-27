<?php

declare(strict_types=1);

namespace Tests\Feature\Projects;

use App\Services\Auth\AuthTokenService;
use Tests\Support\FederationHostFixtures;
use Tests\Support\GuestTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Epic #2841: a Project collaborator and a member of the Project's Team message each other
 * (Project DMs). Never a Team chat, never two collaborators, never someone from another Team.
 *
 * World ({@see ProjectsWorld}): bob is team admin of t1, dave a member of t1, carol in t2.
 *
 * @internal
 */
final class ProjectCollaboratorDirectMessagesTest extends WgwDatabaseTestCase
{
    use FederationHostFixtures;
    use GuestTestFixtures;
    use ProjectsWorld;

    private string $guest;

    /** @var array<string, mixed> */
    private array $project;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpFederationHost();
        $this->guest = $this->seedGuest('gina@outside.example', 'Gina Outside')->username;
        $this->project = $this->createProject('bob', 't1', 'Launch');
        $this->as('bob')->postJson('/api/v1/projects/'.$this->project['id'].'/collaborators', ['username' => $this->guest])->assertCreated();
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_a_member_and_a_collaborator_open_the_same_dm_and_write_in_it(): void
    {
        $fromMember = $this->as('dave')->postJson('/api/v1/chat/dms', ['principal' => $this->guest])
            ->assertOk()->assertJsonPath('kind', 'dm')->assertJsonPath('name', 'Gina Outside')->assertJsonPath('dmPeer', $this->guest);
        $channelId = (string) $fromMember->json('id');

        $this->as($this->guest)->postJson('/api/v1/chat/dms', ['principal' => 'dave'])
            ->assertOk()->assertJsonPath('id', $channelId)->assertJsonPath('name', 'Dave')->assertJsonPath('dmPeer', 'dave');

        $this->as($this->guest)->postJson('/api/v1/chat/channels/'.$channelId.'/messages', ['id' => '01JZ0000000000000000000010', 'body' => 'Hi Dave'])->assertCreated();
        $this->as('dave')->postJson('/api/v1/chat/channels/'.$channelId.'/messages', ['id' => '01JZ0000000000000000000011', 'body' => 'Hi Gina'])->assertCreated();
        $bodies = array_column($this->as('dave')->getJson('/api/v1/chat/channels/'.$channelId.'/messages')->assertOk()->json('list'), 'body');
        $this->assertEqualsCanonicalizing(['Hi Dave', 'Hi Gina'], $bodies);

        $this->assertContains($channelId, array_column($this->as($this->guest)->getJson('/api/v1/chat/channels')->assertOk()->json('list'), 'id'));
        $this->assertContains($channelId, array_column($this->as('dave')->getJson('/api/v1/chat/channels')->assertOk()->json('list'), 'id'));
    }

    public function test_the_dm_stays_private_to_the_pair(): void
    {
        $channelId = (string) $this->as('dave')->postJson('/api/v1/chat/dms', ['principal' => $this->guest])->assertOk()->json('id');

        foreach (['bob', 'carol'] as $other) {
            $this->as($other)->getJson('/api/v1/chat/channels/'.$channelId)->assertNotFound();
            $this->assertNotContains($channelId, array_column($this->as($other)->getJson('/api/v1/chat/channels')->assertOk()->json('list'), 'id'));
        }
    }

    public function test_the_dm_closes_when_the_collaborator_leaves_the_project(): void
    {
        $channelId = (string) $this->as('dave')->postJson('/api/v1/chat/dms', ['principal' => $this->guest])->assertOk()->json('id');

        $this->as('bob')->deleteJson('/api/v1/projects/'.$this->project['id'].'/collaborators/'.$this->guest)->assertNoContent();

        $this->as($this->guest)->getJson('/api/v1/chat/channels/'.$channelId)->assertNotFound();
        $this->as($this->guest)->postJson('/api/v1/chat/channels/'.$channelId.'/messages', ['id' => '01JZ0000000000000000000012', 'body' => 'still there?'])->assertNotFound();
    }

    public function test_the_people_lists_follow_the_project_teams(): void
    {
        $fromGuest = $this->as($this->guest)->getJson('/api/v1/chat/dm-people')->assertOk()->json('list');
        $this->assertSame(['bob', 'dave'], array_column($fromGuest, 'username'));
        $this->assertSame(['guest'], array_unique(array_column($this->as('dave')->getJson('/api/v1/chat/dm-people')->assertOk()->json('list'), 'origin')));
        $this->assertSame([$this->guest], array_column($this->as('dave')->getJson('/api/v1/chat/dm-people')->json('list'), 'username'));
        $this->assertSame([], $this->as('carol')->getJson('/api/v1/chat/dm-people')->assertOk()->json('list'));
    }

    public function test_the_pair_is_limited_to_the_projects_team(): void
    {
        // A member of another Team: unknown, like any stranger.
        $this->as('carol')->postJson('/api/v1/chat/dms', ['principal' => $this->guest])->assertStatus(400);
        $this->as($this->guest)->postJson('/api/v1/chat/dms', ['principal' => 'carol'])->assertStatus(400);

        // Two collaborators never message each other.
        $other = $this->seedGuest('hank@outside.example', 'Hank Outside')->username;
        $this->as('bob')->postJson('/api/v1/projects/'.$this->project['id'].'/collaborators', ['username' => $other])->assertCreated();
        $this->as($this->guest)->postJson('/api/v1/chat/dms', ['principal' => $other])->assertStatus(400);
    }

    public function test_a_federated_collaborator_and_a_member_open_the_same_dm(): void
    {
        $federated = $this->federatedPerson($this->approvedPartner())->username;
        $this->as('bob')->postJson('/api/v1/projects/'.$this->project['id'].'/collaborators', ['username' => $federated])->assertCreated();

        $channelId = (string) $this->as('dave')->postJson('/api/v1/chat/dms', ['principal' => $federated])->assertOk()->json('id');
        $this->as($federated)->postJson('/api/v1/chat/dms', ['principal' => 'dave'])->assertOk()->assertJsonPath('id', $channelId);

        $this->assertContains($federated, array_column($this->as('dave')->getJson('/api/v1/chat/dm-people')->assertOk()->json('list'), 'username'));
        $this->assertContains('dave', array_column($this->as($federated)->getJson('/api/v1/chat/dm-people')->assertOk()->json('list'), 'username'));

        $this->as('carol')->postJson('/api/v1/chat/dms', ['principal' => $federated])->assertStatus(400);
    }

    public function test_two_federated_users_collaborating_on_each_others_teams_share_one_dm(): void
    {
        $partner = $this->approvedPartner();
        $anna = $this->federatedPerson($partner, 'anna', 'sub-anna', ['t2'])->username;
        $ben = $this->federatedPerson($partner, 'ben', 'sub-ben', ['t1'])->username;
        $this->as('bob')->postJson('/api/v1/projects/'.$this->project['id'].'/collaborators', ['username' => $anna])->assertCreated();
        $other = $this->createProject('carol', 't2', 'Other');
        $this->as('carol')->postJson('/api/v1/projects/'.$other['id'].'/collaborators', ['username' => $ben])->assertCreated();

        $channelId = (string) $this->as($anna)->postJson('/api/v1/chat/dms', ['principal' => $ben])->assertOk()->json('id');
        $this->as($ben)->postJson('/api/v1/chat/dms', ['principal' => $anna])->assertOk()->assertJsonPath('id', $channelId);
        $this->assertContains($ben, array_column($this->as($anna)->getJson('/api/v1/chat/dm-people')->assertOk()->json('list'), 'username'));
        $this->assertContains($anna, array_column($this->as($ben)->getJson('/api/v1/chat/dm-people')->assertOk()->json('list'), 'username'));

        $this->as($anna)->postJson('/api/v1/chat/channels/'.$channelId.'/messages', ['id' => '01JZ0000000000000000000020', 'body' => 'Hi Ben'])->assertCreated();

        $this->as('bob')->deleteJson('/api/v1/projects/'.$this->project['id'].'/collaborators/'.$anna)->assertNoContent();

        $this->as($anna)->postJson('/api/v1/chat/dms', ['principal' => $ben])->assertOk()->assertJsonPath('id', $channelId);
        $this->as($ben)->postJson('/api/v1/chat/dms', ['principal' => $anna])->assertOk()->assertJsonPath('id', $channelId);
        foreach ([$anna, $ben] as $who) {
            $bodies = array_column($this->as($who)->getJson('/api/v1/chat/channels/'.$channelId.'/messages')->assertOk()->json('list'), 'body');
            $this->assertSame(['Hi Ben'], $bodies);
        }
    }

    public function test_a_guest_without_a_project_still_has_no_dms(): void
    {
        $fileGuest = $this->seedGuest('ida@outside.example', 'Ida Outside')->username;

        $this->as($fileGuest)->postJson('/api/v1/chat/dms', ['principal' => 'dave'])->assertForbidden();
    }

    private function as(string $username): static
    {
        return $this->withBearer((string) $this->app->make(AuthTokenService::class)->issueForUsername($username)['access_token']);
    }
}
