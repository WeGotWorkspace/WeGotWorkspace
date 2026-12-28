<?php

declare(strict_types=1);

namespace Tests\Feature\Projects;

use App\Services\Jmap\Push\JmapPushStateResolver;
use App\Services\Projects\ProjectCollaboratorGrants;
use Tests\Support\GuestTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Epic #2841 chunk B: the push state follows the collaborator grant set. Adding or removing a
 * collaborator changes the states of what the grant opens for that user, so a removed
 * collaborator never sits on a stale state. Users without a grant keep byte-identical states
 * (`JmapPushStateGoldenTest`).
 */
final class ProjectCollaboratorPushStateTest extends WgwDatabaseTestCase
{
    use GuestTestFixtures;
    use ProjectsWorld;

    private const TYPES = ['Project', 'TaskList', 'Notebook', 'Calendar', 'ChatChannel', 'FileNode'];

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_add_and_remove_change_the_collaborators_states(): void
    {
        $guest = $this->seedGuest()->username;
        $project = $this->createProject('bob', 't1', 'Launch');
        $before = $this->states($guest);

        $this->asUser('bob')->postJson('/api/v1/projects/'.$project['id'].'/collaborators', ['username' => $guest])->assertCreated();
        $added = $this->states($guest);
        $this->asUser('bob')->deleteJson('/api/v1/projects/'.$project['id'].'/collaborators/'.$guest)->assertNoContent();
        $removed = $this->states($guest);
        $this->asUser('bob')->postJson('/api/v1/projects/'.$project['id'].'/collaborators', ['username' => $guest])->assertCreated();
        $readded = $this->states($guest);

        foreach (self::TYPES as $type) {
            $this->assertNotSame($before[$type], $added[$type], $type.' on add');
            $this->assertNotSame($added[$type], $removed[$type], $type.' on remove');
        }
        // Re-adding is a new grant version: the Project state differs from the first grant's.
        $this->assertNotSame($added['Project'], $readded['Project']);
    }

    public function test_a_project_rename_moves_the_collaborators_project_state(): void
    {
        $guest = $this->seedGuest()->username;
        $project = $this->createProject('bob', 't1', 'Launch');
        $this->asUser('bob')->postJson('/api/v1/projects/'.$project['id'].'/collaborators', ['username' => $guest])->assertCreated();
        $before = $this->states($guest)['Project'];

        $this->asUser('bob')->patchJson('/api/v1/projects/'.$project['id'], ['name' => 'Big launch'])->assertOk();

        $this->assertNotSame($before, $this->states($guest)['Project']);
    }

    /** @return array<string, string> type => state */
    private function states(string $username): array
    {
        $this->app->make(ProjectCollaboratorGrants::class)->forget();
        $resolver = $this->app->make(JmapPushStateResolver::class);
        $states = $resolver->resolve($username, $resolver->enabledTypes(self::TYPES, $username))['states'];

        return array_map(static fn (array $state): string => $state['state'], $states);
    }
}
