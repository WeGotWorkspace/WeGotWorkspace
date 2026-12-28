<?php

declare(strict_types=1);

namespace Tests\Feature\JmapRest;

use App\Services\Tasks\InboxTaskListProvisioner;
use App\Services\VObject\VObjectPayloadGuard;
use Tests\Support\OptimisticConcurrencyTestHelpers;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

final class JmapRestPayloadBoundsTest extends WgwDatabaseTestCase
{
    use OptimisticConcurrencyTestHelpers;
    use TasksOverJmap;
    use TasksTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTasksFixtures();
        $this->seedDefaultTaskListFor('bob');
    }

    public function test_oversized_stored_task_read_is_not_found(): void
    {
        $padding = str_repeat('x', VObjectPayloadGuard::MAX_ICS_BYTES);
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:test\r\nSUMMARY:Huge\r\nDESCRIPTION:{$padding}\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        $taskId = $this->seedTaskViaPdo('bob', 'huge-task.ics', $ics);

        // REST answered 413 payload_too_large; Task/get leaves it out (notFound).
        $this->tasksAs('bob')->task($taskId)
            ->assertSetError('notFound');
    }

    public function test_oversized_task_description_create_returns_validation_error(): void
    {
        // max:8192; the REST 400 bad_request is the invalidProperties SetError.
        $this->tasksAs('bob')->create([
            'taskListIds' => [InboxTaskListProvisioner::URI => true],
            'title' => 'Huge',
            'description' => str_repeat('x', 8193),
        ])
            ->assertSetError('invalidProperties');
    }

    public function test_oversized_task_description_put_returns_validation_error(): void
    {
        $taskId = $this->seedTaskViaPdo('bob', 'put-me.ics', $this->sampleTodoIcs('Before'));

        $this->tasksAs('bob')->replace($taskId, [
            'taskListIds' => [InboxTaskListProvisioner::URI => true],
            'title' => 'After',
            'description' => str_repeat('x', 8193),
        ], $this->tasksAs('bob')->etag($taskId))
            ->assertSetError('invalidProperties');
    }

    public function test_oversized_task_description_patch_returns_validation_error(): void
    {
        $taskId = $this->seedTaskViaPdo('bob', 'patch-me.ics', $this->sampleTodoIcs('Before'));

        $this->tasksAs('bob')->patch($taskId, [
            'description' => str_repeat('x', 8193),
        ], $this->tasksAs('bob')->etag($taskId))
            ->assertSetError('invalidProperties');
    }

    public function test_task_list_omits_over_cap_task_and_stays_200(): void
    {
        $normalId = $this->seedTaskViaPdo('bob', 'normal-task.ics', $this->sampleTodoIcs('Normal'));

        $padding = str_repeat('x', VObjectPayloadGuard::MAX_ICS_BYTES);
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:huge-list\r\nSUMMARY:Huge\r\nDESCRIPTION:{$padding}\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        $overCapId = $this->seedTaskViaPdo('bob', 'huge-list.ics', $ics);

        $response = $this->tasksAs('bob')->tasksIn(InboxTaskListProvisioner::URI)
            ->assertSucceeded();

        $ids = array_column($response->json('list'), 'id');
        $this->assertContains($normalId, $ids);
        $this->assertNotContains($overCapId, $ids);
    }

    public function test_task_query_omits_over_cap_task(): void
    {
        $normalId = $this->seedTaskViaPdo('bob', 'normal-query.ics', $this->sampleTodoIcs('Normal'));

        $padding = str_repeat('x', VObjectPayloadGuard::MAX_ICS_BYTES);
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:huge-query\r\nSUMMARY:Huge\r\nDESCRIPTION:{$padding}\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        $overCapId = $this->seedTaskViaPdo('bob', 'huge-query.ics', $ics);

        [$args, $error] = $this->tasksAs('bob')->call('Task/query', [
            'filter' => ['inTaskList' => InboxTaskListProvisioner::URI],
        ]);
        $this->assertNull($error);

        $ids = $args['ids'] ?? null;
        $this->assertIsArray($ids);
        $this->assertContains($normalId, $ids);
        $this->assertNotContains($overCapId, $ids);
    }
}
