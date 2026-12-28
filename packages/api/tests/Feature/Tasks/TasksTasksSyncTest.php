<?php

declare(strict_types=1);

namespace Tests\Feature\Tasks;

use App\Services\Tasks\InboxTaskListProvisioner;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Task list sync after a task move, over TaskList/changes (#3170). Created
 * lists, bad states and Task/query are in JmapTaskListMethodsTest and
 * JmapTaskMethodsTest.
 */
final class TasksTasksSyncTest extends WgwDatabaseTestCase
{
    use TasksOverJmap;
    use TasksTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTasksFixtures();
    }

    public function test_task_list_changes_report_both_lists_after_a_move(): void
    {
        $bob = $this->tasksAs('bob');
        $workId = (string) $bob->createTaskList(['name' => 'Work'])->assertSucceeded()->json('id');
        $taskId = $this->seedTaskViaPdo('bob', 'move-me.ics', $this->sampleTodoIcs('Move me'));
        [$read] = $bob->call('TaskList/get', ['ids' => []]);
        $state = (string) $read['state'];

        $bob->replace($taskId, ['taskListIds' => [$workId => true], 'title' => 'Move me'], $bob->etag($taskId))
            ->assertSucceeded();

        [$changes, $error] = $bob->call('TaskList/changes', ['sinceState' => $state]);
        $this->assertNull($error);
        $updated = $changes['updated'];
        sort($updated);
        $expected = [InboxTaskListProvisioner::URI, $workId];
        sort($expected);
        $this->assertSame($expected, $updated);
    }
}
