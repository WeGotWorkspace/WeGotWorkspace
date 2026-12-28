<?php

declare(strict_types=1);

namespace Tests\Feature\Tasks;

use App\Models\Principal;
use Tests\Support\CollectionMetadataStateAssertions;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Renaming or recolouring a task list moves the TaskList state of everyone
 * who can see it, from the app and from a DAV client alike (#1671).
 */
final class TaskListMetadataStateTest extends WgwDatabaseTestCase
{
    use CollectionMetadataStateAssertions;
    use TasksOverJmap;
    use TasksTestFixtures;

    private const TEAM = 'team';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTasksFixtures();
        $this->seedInboxTaskListFor('alice');
        $this->setUpDavServer();
        $team = $this->seedWgwGroup('principals/groups/'.self::TEAM, 'Team');
        $this->appointTeamAdmin(self::TEAM, 'bob');
        foreach (['bob', 'alice'] as $username) {
            $member = Principal::forUsername($username);
            $this->assertNotNull($member);
            $this->addPrincipalToGroup($team, $member);
        }
    }

    public function test_rename_and_recolour_in_the_app_moves_state_for_owner_and_sharee(): void
    {
        [$ownerId, $shareeId] = $this->sharedList('Errands');
        $before = $this->states();

        $this->tasksAs('bob')->updateTaskList($ownerId, ['name' => 'Errands 2027', 'color' => '#ff0000'])->assertSucceeded()
            ->assertJsonPath('name', 'Errands 2027')
            ->assertJsonPath('color', '#ff0000');

        $this->assertCollectionUpdated($this->changes('bob', $before['bob']), $before['bob'], $ownerId, 'bob');
        $this->assertCollectionUpdated($this->changes('alice', $before['alice']), $before['alice'], $shareeId, 'alice');
    }

    public function test_dav_proppatch_rename_and_recolour_moves_state_for_owner_and_sharee(): void
    {
        [$ownerId, $shareeId] = $this->sharedList('Chores');
        $before = $this->states();

        $this->davProppatch('bob', '/calendars/bob/'.$ownerId, [
            '{DAV:}displayname' => 'Chores 2027',
            self::APPLE_CALENDAR_COLOR => '#00ff00',
        ]);

        $this->assertCollectionUpdated($this->changes('bob', $before['bob']), $before['bob'], $ownerId, 'bob');
        $this->assertCollectionUpdated($this->changes('alice', $before['alice']), $before['alice'], $shareeId, 'alice');

        $owned = $this->tasksAs('bob')->taskList($ownerId)->assertSucceeded();
        $this->assertSame('Chores 2027', $owned->json('name'));
        $this->assertSame('#00ff00', $owned->json('color'));
    }

    public function test_owner_rename_and_recolour_reach_the_sharee(): void
    {
        [$ownerId, $shareeId] = $this->sharedList('Errands');

        $this->tasksAs('bob')->updateTaskList($ownerId, ['name' => 'Errands 2027', 'color' => '#ff0000'])->assertSucceeded();

        $seen = $this->tasksAs('alice')->taskList($shareeId)->assertSucceeded();
        $this->assertSame('Errands 2027', $seen->json('name'));
        $this->assertSame('#ff0000', $seen->json('color'));

        $this->tasksAs('bob')->updateTaskList($ownerId, ['color' => '#00ff00'])->assertSucceeded();
        $this->assertSame('#00ff00', $this->tasksAs('alice')->taskList($shareeId)->json('color'));
    }

    public function test_owner_dav_rename_reaches_the_sharee(): void
    {
        [$ownerId, $shareeId] = $this->sharedList('Chores');

        $this->davProppatch('bob', '/calendars/bob/'.$ownerId, [
            '{DAV:}displayname' => 'Chores 2027',
            self::APPLE_CALENDAR_COLOR => '#00ff00',
        ]);

        $seen = $this->tasksAs('alice')->taskList($shareeId)->assertSucceeded();
        $this->assertSame('Chores 2027', $seen->json('name'));
        $this->assertSame('#00ff00', $seen->json('color'));
    }

    public function test_a_sharees_own_name_and_colour_survive_the_owners_change(): void
    {
        [$ownerId, $shareeId] = $this->sharedList('Errands');
        $this->tasksAs('alice')->updateTaskList($shareeId, ['name' => 'Bob errands', 'color' => '#0000ff'])->assertSucceeded();

        $this->tasksAs('bob')->updateTaskList($ownerId, ['name' => 'Errands 2027', 'color' => '#ff0000'])->assertSucceeded()
            ->assertJsonPath('name', 'Errands 2027');

        $seen = $this->tasksAs('alice')->taskList($shareeId)->assertSucceeded();
        $this->assertSame('Bob errands', $seen->json('name'));
        $this->assertSame('#0000ff', $seen->json('color'));
    }

    public function test_a_sharees_rename_stays_their_own(): void
    {
        [$ownerId, $shareeId] = $this->sharedList('Errands');

        $this->tasksAs('alice')->updateTaskList($shareeId, ['name' => 'Bob errands'])->assertSucceeded();

        $this->assertSame('Errands', $this->tasksAs('bob')->taskList($ownerId)->json('name'));
    }

    public function test_group_list_rename_reaches_every_member(): void
    {
        $id = (string) $this->tasksAs('bob')
            ->createTaskList(['name' => 'Team backlog', 'groupSlug' => self::TEAM])
            ->assertSucceeded()
            ->json('id');
        $this->assertSame($id, $this->listNamed('alice', 'Team backlog')['id']);
        $before = $this->states();

        $this->tasksAs('bob')->updateTaskList($id, ['name' => 'Team sprint', 'color' => '#123456'])->assertSucceeded();

        $this->assertCollectionUpdated($this->changes('alice', $before['alice']), $before['alice'], $id, 'alice');
        $seen = $this->listNamed('alice', 'Team sprint');
        $this->assertSame($id, $seen['id']);
        $this->assertSame('#123456', $seen['color']);
    }

    /**
     * @return array{0: string, 1: string} the owner's and the sharee's list id
     */
    private function sharedList(string $name): array
    {
        $ownerId = (string) $this->tasksAs('bob')
            ->createTaskList(['name' => $name])
            ->assertSucceeded()
            ->json('id');
        $this->tasksAs('bob')->updateTaskList($ownerId, ['shareWith' => ['alice' => ['mayWriteAll' => true]]])->assertSucceeded();

        return [$ownerId, (string) $this->listNamed('alice', $name)['id']];
    }

    /** @return array{bob: string, alice: string} */
    private function states(): array
    {
        return [
            'bob' => (string) $this->changes('bob', null)['newState'],
            'alice' => (string) $this->changes('alice', null)['newState'],
        ];
    }

    /** @return array<string, mixed> */
    private function changes(string $username, ?string $since): array
    {
        $tasks = $this->tasksAs($username);
        if ($since === null) {
            return ['newState' => $tasks->call('TaskList/get', ['ids' => []])[0]['state']];
        }
        [$changes, $error] = $tasks->call('TaskList/changes', ['sinceState' => $since]);
        $this->assertNull($error, (string) json_encode($error));

        return $changes;
    }

    /** @return array<string, mixed> */
    private function listNamed(string $username, string $name): array
    {
        $row = collect($this->tasksAs($username)->taskLists()->assertSucceeded()->json('list'))
            ->first(static fn (array $list): bool => ($list['name'] ?? '') === $name);
        $this->assertIsArray($row, $username.' must see task list '.$name);

        return $row;
    }
}
