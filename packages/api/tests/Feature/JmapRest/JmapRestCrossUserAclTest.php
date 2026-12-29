<?php

declare(strict_types=1);

namespace Tests\Feature\JmapRest;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Tasks\InboxTaskListProvisioner;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

final class JmapRestCrossUserAclTest extends WgwDatabaseTestCase
{
    use TasksOverJmap;
    use TasksTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTasksFixtures();
        $this->seedDefaultTaskListFor('bob');
        $this->seedDefaultTaskListFor('carol');
    }

    public function test_guest_cannot_access_jmap_rest_resources(): void
    {
        $this->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::TASKS],
            'methodCalls' => [['Task/get', ['accountId' => 'bob', 'ids' => ['demo-task']], 'c0']],
        ])->assertUnauthorized();
    }

    public function test_user_cannot_read_other_users_task(): void
    {
        $taskId = $this->seedTaskViaPdo('carol', 'carol-task-read.ics', $this->sampleTodoIcs('Carol Task'));

        $this->tasksAs('bob')->task($taskId)
            ->assertSetError('notFound');
    }

    public function test_user_cannot_update_other_users_task(): void
    {
        $taskId = $this->seedTaskViaPdo('carol', 'carol-task-update.ics', $this->sampleTodoIcs('Carol Task Update'));

        $this->tasksAs('bob')->replace($taskId, $this->sampleTaskCreatePayload())
            ->assertSetError('notFound');

        $this->tasksAs('bob')->patch($taskId, ['title' => 'Hijacked'])
            ->assertSetError('notFound');
    }

    public function test_user_cannot_delete_other_users_task(): void
    {
        $taskId = $this->seedTaskViaPdo('carol', 'carol-task-delete.ics', $this->sampleTodoIcs('Carol Task Delete'));

        $this->tasksAs('bob')->delete($taskId)
            ->assertSetError('notFound');
    }

    public function test_user_cannot_list_other_users_tasks(): void
    {
        $this->seedTaskViaPdo('carol', 'carol-list-task.ics', $this->sampleTodoIcs('Carol List Task'));

        $this->tasksAs('bob')->tasksIn(InboxTaskListProvisioner::URI)
            ->assertJsonPath('list', []);
    }
}
