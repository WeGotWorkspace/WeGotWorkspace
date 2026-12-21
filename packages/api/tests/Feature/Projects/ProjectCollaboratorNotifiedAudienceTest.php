<?php

declare(strict_types=1);

namespace Tests\Feature\Projects;

use App\Services\Notify\NotifiedAudience;
use Tests\Support\FederationHostFixtures;
use Tests\Support\GuestTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * `X-Wgw-Notified` and Project collaborators (#1662, Epic #2841): a member is told the name of a
 * collaborator in a Project they are in, as the Project people list already shows them. Nobody
 * outside that Project is, and a collaborator is told no names at all.
 *
 * World ({@see ProjectsWorld}): bob and dave in t1, carol in t2, alice and erin in no Team.
 *
 * @internal
 */
final class ProjectCollaboratorNotifiedAudienceTest extends WgwDatabaseTestCase
{
    use FederationHostFixtures;
    use GuestTestFixtures;
    use ProjectsWorld;

    private string $guest;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpFederationHost();
        $this->guest = $this->seedGuest()->username;
        $project = $this->createProject('bob', 't1', 'Launch');
        $this->asUser('bob')->postJson('/api/v1/projects/'.$project['id'].'/collaborators', ['username' => $this->guest])->assertCreated();
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_a_member_of_the_project_is_told_the_collaborator_and_team_mates(): void
    {
        $this->assertSame(['bob', $this->guest], $this->audience()->visibleTo('dave', ['bob', $this->guest]));
    }

    public function test_someone_outside_the_project_is_told_nobody_from_it(): void
    {
        $this->assertSame([], $this->audience()->visibleTo('carol', ['bob', 'dave', $this->guest]));
        // An admin role widens nothing: real Team membership counts.
        $this->assertSame([], $this->audience()->visibleTo('alice', ['bob', $this->guest]));
    }

    public function test_a_collaborator_is_told_no_names(): void
    {
        $this->assertSame([], $this->audience()->visibleTo($this->guest, ['bob', 'dave']));
    }

    private function audience(): NotifiedAudience
    {
        return $this->app->make(NotifiedAudience::class);
    }
}
