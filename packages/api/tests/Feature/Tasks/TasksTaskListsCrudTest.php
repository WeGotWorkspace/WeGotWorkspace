<?php

declare(strict_types=1);

namespace Tests\Feature\Tasks;

use App\Models\Principal;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Tasks\InboxTaskListProvisioner;
use App\Support\WgwSettings;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

final class TasksTaskListsCrudTest extends WgwDatabaseTestCase
{
    use TasksOverJmap;
    use TasksTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTasksFixtures();
    }

    public function test_create_update_and_delete_task_list(): void
    {
        $bob = $this->tasksAs('bob');

        $created = $bob->createTaskList([
            'name' => 'Side project',
            'color' => '#336699',
        ])
            ->assertJsonPath('name', 'Side project')
            ->assertJsonPath('color', '#336699');

        $listId = (string) $created->json('id');
        $this->assertNotSame('', $listId);

        $bob->updateTaskList($listId, [
            'name' => 'Renamed project',
            'color' => '#ff5500',
        ])
            ->assertJsonPath('name', 'Renamed project')
            ->assertJsonPath('color', '#ff5500');

        $bob->deleteTaskList($listId)->assertSucceeded();

        $bob->taskList($listId)->assertSetError('notFound');
    }

    public function test_cannot_delete_inbox_task_list(): void
    {
        $this->tasksAs('bob')->deleteTaskList(InboxTaskListProvisioner::URI)->assertSetError('forbidden');
    }

    public function test_a_name_whose_id_another_collection_holds_gets_a_suffix(): void
    {
        $token = $this->userBearerToken();
        $this->withBearer($token)->postJson('/api/v1/notes/notebooks', ['name' => 'Side project', 'id' => 'side-project'])->assertCreated();

        $this->tasksAs('bob', $token)->createTaskList(['name' => 'Side project'])
            ->assertJsonPath('id', 'side-project-2');
    }

    public function test_create_group_scoped_task_list(): void
    {
        $team = $this->seedWgwGroup('principals/groups/team', 'Team');
        $this->appointTeamAdmin('team', 'bob');
        $bob = Principal::forUsername('bob');
        $this->assertNotNull($bob);
        $this->addPrincipalToGroup($team, $bob);
        $tasks = $this->tasksAs('bob');

        $response = $tasks->createTaskList([
            'name' => 'Roadmap',
            'color' => '#22c55e',
            'groupSlug' => 'team',
        ])
            ->assertJsonPath('name', 'Roadmap')
            ->assertJsonPath('color', '#22c55e')
            ->assertJsonPath('scope', 'group')
            ->assertJsonPath('groupSlug', 'team')
            ->assertJsonPath('id', 'roadmap');

        $listId = (string) $response->json('id');
        $this->assertNotSame('', $listId);

        $tasks->taskList($listId)
            ->assertJsonPath('scope', 'group')
            ->assertJsonPath('groupSlug', 'team');
    }

    public function test_owner_can_move_personal_list_to_a_group(): void
    {
        $team = $this->seedWgwGroup('principals/groups/team', 'Team');
        $this->appointTeamAdmin('team', 'bob');
        $bob = Principal::forUsername('bob');
        $this->assertNotNull($bob);
        $this->addPrincipalToGroup($team, $bob);
        $tasks = $this->tasksAs('bob');

        $listId = (string) $tasks->createTaskList([
            'name' => 'Roadmap',
            'color' => '#22c55e',
        ])->assertSucceeded()->json('id');

        $tasks->updateTaskList($listId, [
            'groupSlug' => 'team',
        ])
            ->assertJsonPath('id', $listId)
            ->assertJsonPath('scope', 'group')
            ->assertJsonPath('groupSlug', 'team');
    }

    public function test_calendars_list_excludes_vtodo_only_inbox(): void
    {
        $this->setAppSetting(WgwSettings::CALENDAR_ENABLED, true);

        $response = $this->withBearer($this->userBearerToken())->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::CALENDARS],
            'methodCalls' => [
                ['Calendar/get', ['accountId' => 'bob', 'ids' => null], 'c0'],
            ],
        ])->assertOk();

        $ids = array_column($response->json('methodResponses.0.1.list'), 'id');
        $this->assertNotContains(InboxTaskListProvisioner::URI, $ids);
    }
}
