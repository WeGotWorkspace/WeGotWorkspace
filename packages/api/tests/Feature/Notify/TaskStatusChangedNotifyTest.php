<?php

declare(strict_types=1);

namespace Tests\Feature\Notify;

use App\Models\Notification;
use App\Services\Notify\NotificationView;
use App\Services\Notify\NotificationViews;
use App\Services\Notify\NotifiedRecipients;
use App\Services\Notify\TaskStatusChangedNotify;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Task workflowStatus change → list ACL owners suite inbox (Task #798).
 */
final class TaskStatusChangedNotifyTest extends WgwDatabaseTestCase
{
    use TasksOverJmap;
    use TasksTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTasksFixtures();
        $this->seedInboxTaskListFor('alice');
        // Users here share with each other; Epic #1915 only lets colleagues share.
        $this->seedSharedTeamForEveryone();
    }

    public function test_sharee_status_change_notifies_owner_not_actor(): void
    {
        $listId = $this->createPersonalList('bob', 'Status Projects');
        $this->shareListWrite('bob', $listId, 'alice');
        $sharedId = (string) $this->listNamed('alice', 'Status Projects')['id'];

        $taskId = (string) $this->tasksAs('bob')->create([
            'taskListIds' => [$listId => true],
            'title' => 'Pay rent',
        ])->assertSucceeded()->json('id');

        Notification::query()->delete();

        $this->tasksAs('alice')->patch($taskId, [
            'workflowStatus' => 'completed',
            'progress' => 100,
        ], $this->tasksAs('alice')->etag($taskId))
            ->assertSucceeded()
            // The writer learns whom to send a mesh check-now (#1662).
            ->assertHeader(NotifiedRecipients::HEADER, 'bob');

        $this->assertSame(1, Notification::query()->where('principal', 'bob')->where('action', 'status_changed')->count());
        $this->assertSame(0, Notification::query()->where('principal', 'alice')->where('action', 'status_changed')->count());

        $row = Notification::query()->where('principal', 'bob')->where('action', 'status_changed')->first();
        $this->assertNotNull($row);
        $this->assertSame(TaskStatusChangedNotify::NAVIGATE, $row->navigate);
        $this->assertSame('Alice completed Pay rent', $this->shown($row)->title);
        $this->assertSame('completed', $this->shown($row)->body);
        $this->assertIsArray($row->data);
        $this->assertSame('alice', $row->data['actorUsername'] ?? null);
        $this->assertSame('Alice', $this->shown($row)->data['actor'] ?? null);
        $this->assertSame('completed', $row->data['toStatus'] ?? null);
        $this->assertSame($taskId, $row->data['taskId'] ?? null);
        $this->assertStringStartsWith('tasks.status_changed:', (string) $row->tag);
        $this->assertNotSame('', (string) ($row->data['taskListId'] ?? ''));
        $this->assertNotSame($sharedId, '');
    }

    public function test_owner_self_status_change_does_not_self_notify(): void
    {
        $taskId = (string) $this->tasksAs('bob')->create([
            ...$this->sampleTaskCreatePayload(),
            'title' => 'Self status',
        ])->assertSucceeded()->json('id');

        Notification::query()->delete();

        $this->tasksAs('bob')->patch($taskId, [
            'workflowStatus' => 'in-process',
            'progress' => 25,
        ], $this->tasksAs('bob')->etag($taskId))->assertSucceeded();

        $this->assertSame(0, Notification::query()->where('action', 'status_changed')->count());
    }

    public function test_rapid_status_flips_supersede_same_task_row(): void
    {
        $listId = $this->createPersonalList('bob', 'Flip List');
        $this->shareListWrite('bob', $listId, 'alice');

        $taskId = (string) $this->tasksAs('bob')->create([
            'taskListIds' => [$listId => true],
            'title' => 'Flip me',
        ])->assertSucceeded()->json('id');

        Notification::query()->delete();

        $this->tasksAs('alice')->patch($taskId, [
            'workflowStatus' => 'in-process',
            'progress' => 50,
        ], $this->tasksAs('alice')->etag($taskId))->assertSucceeded();

        $before = Notification::query()->where('principal', 'bob')->where('action', 'status_changed')->first();
        $this->assertNotNull($before);
        $beforeId = $before->id;

        $this->tasksAs('alice')->patch($taskId, [
            'workflowStatus' => 'completed',
            'progress' => 100,
        ], $this->tasksAs('alice')->etag($taskId))->assertSucceeded();

        $this->assertSame(1, Notification::query()->where('principal', 'bob')->where('action', 'status_changed')->count());
        $after = Notification::query()->where('principal', 'bob')->where('action', 'status_changed')->first();
        $this->assertNotNull($after);
        $this->assertSame($beforeId, $after->id);
        $this->assertSame('Alice completed Flip me', $this->shown($after)->title);
        $this->assertSame('completed', $after->data['toStatus'] ?? null);
    }

    private function createPersonalList(string $username, string $name): string
    {
        return (string) $this->tasksAs($username)->createTaskList(['name' => $name])
            ->assertSucceeded()
            ->json('id');
    }

    private function shareListWrite(string $owner, string $listId, string $sharee): void
    {
        $this->tasksAs($owner)->updateTaskList($listId, [
            'shareWith' => [$sharee => ['mayWriteAll' => true]],
        ])
            ->assertSucceeded();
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

    /** What the bell shows for this row: rows keep references, the text is resolved (#3034). */
    private function shown(Notification $row): NotificationView
    {
        $views = app(NotificationViews::class);
        $views->prime([$row]);

        return $views->of($row);
    }
}
