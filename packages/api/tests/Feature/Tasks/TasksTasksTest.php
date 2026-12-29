<?php

declare(strict_types=1);

namespace Tests\Feature\Tasks;

use App\Models\CalendarObject;
use App\Services\Tasks\Conversion\IcsJmapTaskConverter;
use App\Services\Tasks\InboxTaskListProvisioner;
use Tests\Support\Tasks\TasksJmapClient;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

final class TasksTasksTest extends WgwDatabaseTestCase
{
    use TasksOverJmap;
    use TasksTestFixtures;

    private ?TasksJmapClient $bobTasks = null;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTasksFixtures();
    }

    public function test_list_tasks_in_task_list(): void
    {
        $taskId = $this->seedTaskViaPdo('bob', 'buy-milk.ics', $this->sampleTodoIcs('Buy milk'));

        $this->bob()->tasksIn(InboxTaskListProvisioner::URI)
            ->assertJsonCount(1, 'list')
            ->assertJsonPath('list.0.id', $taskId)
            ->assertJsonPath('list.0.@type', 'Task')
            ->assertJsonPath('list.0.taskListId', InboxTaskListProvisioner::URI)
            ->assertJsonPath('list.0.title', 'Buy milk');
    }

    public function test_show_task(): void
    {
        $taskId = $this->seedTaskViaPdo('bob', 'buy-milk.ics', $this->sampleTodoIcs('Buy milk'));

        $this->bob()->task($taskId)
            ->assertJsonPath('id', $taskId)
            ->assertJsonPath('@type', 'Task')
            ->assertJsonPath('title', 'Buy milk')
            ->assertJsonPath('workflowStatus', 'needs-action');
    }

    public function test_create_task(): void
    {
        $response = $this->bob()->create($this->sampleTaskCreatePayload());

        $response->assertJsonPath('@type', 'Task')
            ->assertJsonPath('taskListId', InboxTaskListProvisioner::URI)
            ->assertJsonPath('title', 'New Task')
            ->assertJsonPath('due', '2026-06-15T09:00:00');

        $taskId = (string) $response->json('id');
        $this->assertNotSame('', $taskId);

        $this->assertContains($taskId, $this->taskIdsIn(InboxTaskListProvisioner::URI));
    }

    public function test_create_task_with_priority_persists_ical_priority(): void
    {
        $response = $this->bob()->create([
            ...$this->sampleTaskCreatePayload(),
            'priority' => 1,
        ]);

        $response->assertJsonPath('priority', 1);

        $taskId = (string) $response->json('id');

        $this->bob()->task($taskId)->assertJsonPath('priority', 1);

        $stored = $this->findBobTaskObject($taskId);
        $this->assertNotNull($stored);
        $ics = is_string($stored->calendardata) ? $stored->calendardata : (string) $stored->calendardata;
        $this->assertStringContainsString('PRIORITY:1', $ics);
    }

    public function test_read_task_with_ical_priority_returns_same_value(): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//WeGotWorkspace//Tasks Test//EN\r\nBEGIN:VTODO\r\nUID:urn:uuid:prio-high\r\nSUMMARY:High priority task\r\nPRIORITY:1\r\nSTATUS:NEEDS-ACTION\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        $taskId = $this->seedTaskViaPdo('bob', 'high-priority.ics', $ics);

        $this->bob()->task($taskId)->assertJsonPath('priority', 1);
    }

    public function test_update_task(): void
    {
        $taskId = $this->seedTaskViaPdo('bob', 'buy-milk.ics', $this->sampleTodoIcs('Buy milk'));

        $this->bob()->replace($taskId, [
            'title' => 'Buy oat milk',
            'workflowStatus' => 'completed',
            'progress' => 100,
        ], $this->bob()->etag($taskId))
            ->assertJsonPath('id', $taskId)
            ->assertJsonPath('title', 'Buy oat milk')
            ->assertJsonPath('workflowStatus', 'completed')
            ->assertJsonPath('progress', 100);
    }

    public function test_update_with_another_task_list_moves_the_task(): void
    {
        $taskId = $this->seedTaskViaPdo('bob', 'buy-milk.ics', $this->sampleTodoIcs('Buy milk'));
        $workId = $this->createTaskList('Work');

        $this->bob()->replace($taskId, [
            'taskListIds' => [$workId => true],
            'title' => 'Buy oat milk',
        ], $this->bob()->etag($taskId))
            ->assertJsonPath('id', $taskId)
            ->assertJsonPath('taskListId', $workId)
            ->assertJsonPath('title', 'Buy oat milk');
        $this->assertSame([], $this->taskIdsIn(InboxTaskListProvisioner::URI));
        $this->assertSame([$taskId], $this->taskIdsIn($workId));
        $this->bob()->task($taskId)->assertJsonPath('taskListId', $workId);
    }

    public function test_move_answers_a_new_etag_for_the_next_write(): void
    {
        $taskId = $this->seedTaskViaPdo('bob', 'buy-milk.ics', $this->sampleTodoIcs('Buy milk'));
        $workId = $this->createTaskList('Work');

        $moved = $this->bob()->replace($taskId, ['taskListIds' => [$workId => true], 'title' => 'Buy milk'], $this->bob()->etag($taskId))
            ->assertSucceeded();

        $this->bob()->patch($taskId, ['title' => 'Buy oat milk'], (string) $moved->json('etag'))
            ->assertJsonPath('taskListId', $workId)
            ->assertJsonPath('title', 'Buy oat milk');
    }

    public function test_move_to_an_unknown_task_list_is_not_found_and_keeps_the_task(): void
    {
        $taskId = $this->seedTaskViaPdo('bob', 'buy-milk.ics', $this->sampleTodoIcs('Buy milk'));

        $this->bob()->replace($taskId, ['taskListIds' => ['no-such-list' => true], 'title' => 'Buy milk'], $this->bob()->etag($taskId))
            ->assertSetError('notFound');

        $this->assertSame([$taskId], $this->taskIdsIn(InboxTaskListProvisioner::URI));
    }

    public function test_move_of_a_task_that_shares_its_file_is_refused(): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\n"
            ."BEGIN:VTODO\r\nUID:first\r\nSUMMARY:First\r\nEND:VTODO\r\n"
            ."BEGIN:VTODO\r\nUID:second\r\nSUMMARY:Second\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        $this->seedTaskViaPdo('bob', 'pair.ics', $ics);
        $taskId = 'pair#first';
        $workId = $this->createTaskList('Work');

        // REST answered 409; Task/set names the property it cannot apply.
        $this->bob()->replace($taskId, ['taskListIds' => [$workId => true], 'title' => 'First'], $this->bob()->etag($taskId))
            ->assertSetError('invalidProperties');

        $this->assertSame([], $this->taskIdsIn($workId));
    }

    public function test_patch_task(): void
    {
        $taskId = $this->seedTaskViaPdo('bob', 'buy-milk.ics', $this->sampleTodoIcs('Buy milk'));

        $this->bob()->patch($taskId, [
            'workflowStatus' => 'in-process',
            'progress' => 25,
        ], $this->bob()->etag($taskId))
            ->assertJsonPath('title', 'Buy milk')
            ->assertJsonPath('workflowStatus', 'in-process')
            ->assertJsonPath('progress', 25);
    }

    public function test_patch_to_utc_reads_back_as_the_utc_zone(): void
    {
        $taskId = $this->seedTaskViaPdo('bob', 'utc-due.ics', $this->sampleTodoIcs('Call back'));

        $this->bob()->patch($taskId, [
            'due' => '2026-11-06T09:45:00',
            'showWithoutTime' => false,
            'timeZone' => 'UTC',
        ], $this->bob()->etag($taskId))
            ->assertJsonPath('due', '2026-11-06T09:45:00')
            ->assertJsonPath('timeZone', 'UTC');
        $this->bob()->task($taskId)
            ->assertJsonPath('due', '2026-11-06T09:45:00')
            ->assertJsonPath('timeZone', 'UTC');
    }

    public function test_patch_removes_one_alert_sent_as_null(): void
    {
        $taskId = $this->seedTaskViaPdo('bob', 'two-alerts.ics', $this->sampleTodoIcs('Pack'));
        $alert = static fn (string $offset): array => [
            '@type' => 'Alert',
            'action' => 'display',
            'trigger' => ['@type' => 'OffsetTrigger', 'offset' => $offset, 'relativeTo' => 'end'],
        ];

        $added = $this->bob()->patch($taskId, [
            'due' => '2026-11-06',
            'showWithoutTime' => true,
            'alerts' => ['alert1' => $alert('-PT30M'), 'alert2' => $alert('-P1D')],
        ], $this->bob()->etag($taskId));
        $added->assertJsonCount(2, 'alerts');

        $removed = $this->bob()->patch($taskId, [
            'alerts' => ['alert1' => null, 'alert2' => $alert('-P1D')],
        ], (string) $added->json('etag'));

        $removed->assertJsonCount(1, 'alerts');
        $this->assertSame('-P1D', $removed->json('alerts.alert1.trigger.offset'));
    }

    public function test_delete_task(): void
    {
        $taskId = $this->seedTaskViaPdo('bob', 'buy-milk.ics', $this->sampleTodoIcs('Buy milk'));

        $this->bob()->delete($taskId, $this->bob()->etag($taskId))->assertSucceeded();

        $this->bob()->task($taskId)->assertSetError('notFound');
    }

    public function test_user_cannot_read_other_users_task(): void
    {
        $taskId = $this->seedTaskViaPdo('carol', 'carol-task.ics', $this->sampleTodoIcs('Carol task'));

        $this->bob()->task($taskId)->assertSetError('notFound');
    }

    public function test_create_rejects_server_owned_fields(): void
    {
        $this->bob()->create([
            'taskListIds' => [InboxTaskListProvisioner::URI => true],
            'title' => 'Rejected',
            'id' => 'client-id',
        ])
            ->assertSetError('invalidProperties');
    }

    public function test_create_task_with_recurrence_persists_rrule(): void
    {
        $response = $this->bob()->create([
            'taskListIds' => [InboxTaskListProvisioner::URI => true],
            'title' => 'Weekly review',
            'due' => '2026-06-02T10:00:00',
            'recurrenceRules' => [
                [
                    '@type' => 'RecurrenceRule',
                    'frequency' => 'weekly',
                    'byDay' => ['MO'],
                ],
            ],
        ]);

        // #3145: sent in the legacy form, read back in the RFC 8984 form.
        $response->assertJsonCount(1, 'recurrenceRules')
            ->assertJsonPath('recurrenceRules.0.frequency', 'weekly')
            ->assertJsonPath('recurrenceRules.0.byDay.0', ['@type' => 'NDay', 'day' => 'mo']);
    }

    public function test_create_task_with_rfc_8984_recurrence(): void
    {
        $response = $this->bob()->create([
            'taskListIds' => [InboxTaskListProvisioner::URI => true],
            'title' => 'Quarterly close',
            'due' => '2026-03-27T10:00:00',
            'recurrenceRules' => [
                [
                    '@type' => 'RecurrenceRule',
                    'frequency' => 'yearly',
                    'byDay' => [['@type' => 'NDay', 'day' => 'fr', 'nthOfPeriod' => -1]],
                    'byMonth' => ['3', '6'],
                    'byHour' => [10],
                ],
            ],
        ]);

        $response->assertJsonPath('recurrenceRules.0.byDay', [['@type' => 'NDay', 'day' => 'fr', 'nthOfPeriod' => -1]])
            ->assertJsonPath('recurrenceRules.0.byMonth', ['3', '6'])
            ->assertJsonPath('recurrenceRules.0.byHour', [10]);
    }

    private function findBobTaskObject(string $taskId): ?CalendarObject
    {
        $parsed = IcsJmapTaskConverter::parseTaskId($taskId);
        $objectUri = $parsed['objectUri'];

        $row = CalendarObject::query()
            ->from('calendarobjects as o')
            ->join('calendarinstances as i', 'i.calendarid', '=', 'o.calendarid')
            ->where('o.uri', $objectUri)
            ->where('i.principaluri', 'principals/bob')
            ->select('o.id')
            ->first();

        if ($row === null) {
            return null;
        }

        return CalendarObject::query()->find((int) $row->id);
    }

    private function bob(): TasksJmapClient
    {
        return $this->bobTasks ??= $this->tasksAs('bob');
    }

    private function createTaskList(string $name): string
    {
        return (string) $this->bob()->createTaskList(['name' => $name])->assertSucceeded()->json('id');
    }

    /** @return list<string> */
    private function taskIdsIn(string $taskListId): array
    {
        return $this->bob()->taskIdsIn($taskListId);
    }
}
