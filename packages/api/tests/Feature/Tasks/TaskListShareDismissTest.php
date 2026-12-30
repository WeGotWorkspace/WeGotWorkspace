<?php

declare(strict_types=1);

namespace Tests\Feature\Tasks;

use App\Models\Principal;
use Tests\Support\Tasks\TasksJmapResult;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Dismissing an inbound task-list share ends access by every id until the
 * sharee restores it with `isSubscribed: true`. The owner's grant stays.
 */
final class TaskListShareDismissTest extends WgwDatabaseTestCase
{
    use TasksOverJmap;
    use TasksTestFixtures;

    private const TEAM = 'team';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTasksFixtures();
        $this->seedInboxTaskListFor('alice');
        // Users here share with each other; Epic #1915 only lets colleagues share.
        $this->seedSharedTeamForEveryone();
    }

    public function test_dismissed_task_list_no_longer_resolves_by_id(): void
    {
        [$listId, $sharedId, $taskId] = $this->sharedListWithTask('Dismiss Me');

        $this->tasksAs('alice')->deleteTaskList($sharedId)->assertSucceeded();

        $this->assertNotFound($this->tasksAs('alice')->taskList($sharedId));
        $this->assertNotFound($this->tasksAs('alice')->updateTaskList($sharedId, ['name' => 'Renamed']));
        $this->assertNotFound($this->tasksAs('alice')->deleteTaskList($sharedId));
        $this->assertNotFound($this->tasksAs('alice')->tasksIn($sharedId));
        [$query] = $this->tasksAs('alice')->call('Task/query', ['filter' => ['inTaskList' => $sharedId]]);
        $this->assertSame([], $query['ids']);
        $this->assertNotFound($this->tasksAs('alice')->task($taskId));
        $this->assertNotFound($this->tasksAs('alice')->patch($taskId, ['title' => 'Edited'], '"any"'));
        $this->assertNotFound($this->tasksAs('alice')->delete($taskId, '"any"'));
        $this->assertNotFound($this->tasksAs('alice')->create([
            'taskListIds' => [$sharedId => true],
            'title' => 'Into a dismissed list',
        ]));

        $this->assertNotContains('Dismiss Me', $this->listNames('alice'));
        $owner = $this->tasksAs('bob')->taskList($listId)->assertSucceeded();
        $this->assertIsArray($owner->json('shareWith.alice'));
        $this->tasksAs('bob')->task($taskId)->assertJsonPath('title', 'Owner task');
    }

    public function test_restoring_a_dismissed_task_list_brings_access_back(): void
    {
        [, $sharedId, $taskId] = $this->sharedListWithTask('Come Back');
        $this->tasksAs('alice')->deleteTaskList($sharedId)->assertSucceeded();

        $this->tasksAs('alice')->updateTaskList($sharedId, ['isSubscribed' => true])
            ->assertJsonPath('id', $sharedId)
            ->assertJsonPath('isSharee', true);

        $this->assertContains('Come Back', $this->listNames('alice'));
        $this->tasksAs('alice')->taskList($sharedId)->assertSucceeded();
        $this->tasksAs('alice')->task($taskId)->assertJsonPath('title', 'Owner task');
        $this->tasksAs('alice')->create(['taskListIds' => [$sharedId => true], 'title' => 'After restore'])
            ->assertSucceeded();
    }

    public function test_restore_and_rename_in_one_patch(): void
    {
        [, $sharedId] = $this->sharedListWithTask('Old Name');
        $this->tasksAs('alice')->deleteTaskList($sharedId)->assertSucceeded();

        $this->tasksAs('alice')->updateTaskList($sharedId, ['isSubscribed' => true, 'name' => 'My Copy'])
            ->assertJsonPath('name', 'My Copy');

        $this->assertContains('My Copy', $this->listNames('alice'));
    }

    public function test_a_rejected_restore_leaves_the_list_dismissed(): void
    {
        [, $sharedId, $taskId] = $this->sharedListWithTask('Stay Gone');
        $this->tasksAs('alice')->deleteTaskList($sharedId)->assertSucceeded();
        $patch = fn (array $body): TasksJmapResult => $this->tasksAs('alice')->updateTaskList($sharedId, $body);

        $patch(['isSubscribed' => true, 'description' => 'Not mine to change'])->assertSetError('forbidden');
        $patch(['isSubscribed' => true, 'name' => ' '])->assertSetError('invalidProperties');
        // Only `true` restores, so a non-boolean leaves the list dismissed and unknown.
        $patch(['isSubscribed' => 1])->assertSetError('notFound');

        $this->assertNotFound($this->tasksAs('alice')->taskList($sharedId));
        $this->assertNotFound($this->tasksAs('alice')->task($taskId));
    }

    public function test_is_subscribed_false_dismisses_like_delete(): void
    {
        [$listId, $sharedId, $taskId] = $this->sharedListWithTask('Unsubscribe');

        $this->tasksAs('alice')->updateTaskList($sharedId, ['isSubscribed' => false])
            ->assertSucceeded();

        $this->assertNotContains('Unsubscribe', $this->listNames('alice'));
        $this->assertNotFound($this->tasksAs('alice')->task($taskId));
        $this->tasksAs('bob')->taskList($listId)->assertSucceeded();
    }

    public function test_a_revoked_share_cannot_be_restored(): void
    {
        [$listId, $sharedId] = $this->sharedListWithTask('Revoked');
        $this->tasksAs('alice')->deleteTaskList($sharedId)->assertSucceeded();
        $this->tasksAs('bob')->updateTaskList($listId, ['shareWith' => ['alice' => null]])
            ->assertSucceeded();

        $this->assertNotFound($this->tasksAs('alice')->updateTaskList($sharedId, ['isSubscribed' => true]));
        $this->assertNotContains('Revoked', $this->listNames('alice'));
    }

    public function test_is_subscribed_does_not_change_an_owned_list(): void
    {
        $listId = $this->createPersonalList('bob', 'Mine');

        $this->tasksAs('bob')->updateTaskList($listId, ['isSubscribed' => false])->assertSucceeded();

        $this->tasksAs('bob')->taskList($listId)->assertSucceeded();
        $this->assertContains('Mine', $this->listNames('bob'));
    }

    public function test_dismissing_a_list_shared_with_a_group_ends_access_for_that_member_only(): void
    {
        $team = $this->seedWgwGroup('principals/groups/'.self::TEAM, 'Team');
        foreach (['alice', 'carol'] as $username) {
            $principal = Principal::forUsername($username);
            $this->assertNotNull($principal);
            $this->addPrincipalToGroup($team, $principal);
        }
        // Epic #1915: only a member of a Team may share with it.
        $this->seedSharedTeam(self::TEAM, 'bob');
        $listId = $this->createPersonalList('bob', 'Team Share');
        $this->tasksAs('bob')->updateTaskList($listId, ['shareWith' => ['groups/'.self::TEAM => ['mayReadItems' => true]]])
            ->assertSucceeded();
        $sharedId = (string) $this->listNamed('alice', 'Team Share')['id'];

        $this->tasksAs('alice')->deleteTaskList($sharedId)->assertSucceeded();

        $this->assertNotFound($this->tasksAs('alice')->taskList($sharedId));
        $this->tasksAs('carol')->taskList($sharedId)->assertSucceeded();

        $this->tasksAs('alice')->updateTaskList($sharedId, ['isSubscribed' => true])->assertSucceeded();
        $this->tasksAs('alice')->taskList($sharedId)->assertSucceeded();
    }

    /**
     * @return array{0: string, 1: string, 2: string} owner list id, sharee list id, owner task id
     */
    private function sharedListWithTask(string $name): array
    {
        $listId = $this->createPersonalList('bob', $name);
        $this->tasksAs('bob')->updateTaskList($listId, ['shareWith' => ['alice' => ['mayWriteAll' => true]]])
            ->assertSucceeded();
        $taskId = (string) $this->tasksAs('bob')->create(['taskListIds' => [$listId => true], 'title' => 'Owner task'])
            ->assertSucceeded()
            ->json('id');

        return [$listId, (string) $this->listNamed('alice', $name)['id'], $taskId];
    }

    private function assertNotFound(TasksJmapResult $result): void
    {
        $result->assertSetError('notFound');
    }

    private function createPersonalList(string $username, string $name): string
    {
        return (string) $this->tasksAs($username)->createTaskList(['name' => $name])
            ->assertSucceeded()
            ->json('id');
    }

    /**
     * @return list<string>
     */
    private function listNames(string $username): array
    {
        return collect($this->tasksAs($username)->taskLists()->assertSucceeded()->json('list'))
            ->pluck('name')
            ->all();
    }

    /**
     * @return array<string, mixed>
     */
    private function listNamed(string $username, string $name): array
    {
        $list = $this->tasksAs($username)->taskLists()->assertSucceeded()->json('list');
        $row = collect($list)->first(static fn (array $item): bool => ($item['name'] ?? '') === $name);
        $this->assertIsArray($row, "Expected {$username} to see task list {$name}");

        return $row;
    }
}
