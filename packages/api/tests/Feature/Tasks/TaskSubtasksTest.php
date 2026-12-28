<?php

declare(strict_types=1);

namespace Tests\Feature\Tasks;

use App\Models\CalendarObject;
use App\Services\Tasks\InboxTaskListProvisioner;
use Tests\Support\Tasks\TasksJmapResult;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Subtasks over REST (#1415): a child task carries `relatedTo` with a parent
 * link, stored as RELATED-TO;RELTYPE=PARENT so other CalDAV clients see it.
 */
final class TaskSubtasksTest extends WgwDatabaseTestCase
{
    use TasksOverJmap;
    use TasksTestFixtures;

    private const LIST = InboxTaskListProvisioner::URI;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTasksFixtures();
    }

    public function test_create_a_subtask_and_read_it_back_in_the_lean_list(): void
    {
        $parent = $this->create(['title' => 'Ship invoice']);
        $parentUid = (string) $parent->json('uid');

        $child = $this->create([
            'title' => 'Draft invoice',
            'relatedTo' => [$parentUid => ['@type' => 'Relation', 'relation' => ['parent' => true]]],
        ]);
        $child->assertJsonPath('relatedTo.'.$this->key($parentUid).'.relation.parent', true);

        $stored = $this->stored((string) $child->json('id'));
        $this->assertStringContainsString('RELATED-TO;RELTYPE=PARENT:'.$parentUid."\r\n", $stored);

        $rows = $this->tasksAs('bob')->tasksIn(self::LIST)
            ->assertSucceeded()
            ->json('list');
        $row = collect($rows)->firstWhere('id', $child->json('id'));
        $this->assertIsArray($row);
        $this->assertTrue($row['relatedTo'][$parentUid]['relation']['parent'] ?? false);
    }

    public function test_patch_sets_and_clears_the_parent(): void
    {
        $child = $this->create(['title' => 'Loose task']);
        $taskId = (string) $child->json('id');

        $this->patchTask($taskId, ['relatedTo' => ['p-1' => ['relation' => ['parent' => true]]]])
            ->assertJsonPath('relatedTo.p-1.relation.parent', true);

        $this->patchTask($taskId, ['relatedTo' => null])
            ->assertJsonMissingPath('relatedTo');
        $this->assertStringNotContainsString('RELATED-TO', $this->stored((string) $child->json('id')));
    }

    public function test_a_link_to_the_task_itself_is_refused_on_patch_and_put(): void
    {
        $task = $this->create(['title' => 'Loop']);
        $id = (string) $task->json('id');
        $uid = (string) $task->json('uid');
        $before = $this->stored($id);

        $this->patchTask($id, ['relatedTo' => [$uid => ['relation' => ['parent' => true]]]])->assertSetError('invalidProperties');
        // A self-link mixed with a real parent refuses the whole write.
        $this->patchTask($id, ['relatedTo' => [
            'p-1' => ['relation' => ['parent' => true]],
            $uid => ['relation' => ['parent' => true]],
        ]])->assertSetError('invalidProperties');

        $etag = (string) $this->tasksAs('bob')->task($id)->assertSucceeded()->json('etag');
        $this->tasksAs('bob')->replace($id, [
            'taskListIds' => [self::LIST => true],
            'title' => 'Loop',
            'relatedTo' => [$uid => ['relation' => ['parent' => true]]],
        ], $etag)->assertSetError('invalidProperties');

        $this->assertSame($before, $this->stored($id));
    }

    public function test_invalid_related_to_is_refused(): void
    {
        $this->tasksAs('bob')->create([
            'taskListIds' => [self::LIST => true],
            'title' => 'Bad',
            'relatedTo' => ['p-1' => ['relation' => ['parent' => 'yes']]],
        ])
            ->assertSetError('invalidProperties');

        // Task/set does not refuse a self-link on create (REST answered 400);
        // the converter's last guard keeps it out of the stored object.
        $self = $this->tasksAs('bob')->create([
            'taskListIds' => [self::LIST => true],
            'uid' => 'me-1',
            'title' => 'Self',
            'relatedTo' => ['me-1' => ['relation' => ['parent' => true]]],
        ])->assertSucceeded();
        $this->assertStringNotContainsString('RELATED-TO', $this->stored((string) $self->json('id')));

        $child = $this->create(['title' => 'Fine']);
        $this->patchTask((string) $child->json('id'), ['relatedTo' => ['not', 'a', 'map']])
            ->assertSetError('invalidProperties');
    }

    public function test_a_caldav_subtask_shows_its_parent(): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Tasks.org//EN\r\nBEGIN:VTODO\r\nUID:c-1\r\n"
            ."DTSTAMP:20260101T000000Z\r\nSUMMARY:Send invoice\r\nRELATED-TO:p-1\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        $taskId = $this->seedTaskViaPdo('bob', 'c-1.ics', $ics);

        $this->tasksAs('bob')->task($taskId)
            ->assertJsonPath('relatedTo.p-1.relation.parent', true)
            ->assertJsonMissingPath('icsProps.RELATED-TO');
    }

    public function test_a_stored_self_link_does_not_block_a_patch(): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Other//EN\r\nBEGIN:VTODO\r\nUID:s-1\r\n"
            ."DTSTAMP:20260101T000000Z\r\nSUMMARY:Old\r\nRELATED-TO;RELTYPE=PARENT:s-1\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        $taskId = $this->seedTaskViaPdo('bob', 's-1.ics', $ics);

        $this->patchTask($taskId, ['title' => 'x'])
            ->assertJsonPath('title', 'x')
            ->assertJsonMissingPath('relatedTo');
    }

    public function test_a_put_without_related_to_keeps_every_stored_link_and_leaves_the_override_alone(): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Other//EN\r\nBEGIN:VTODO\r\nUID:m-1\r\n"
            ."DTSTAMP:20260101T000000Z\r\nSUMMARY:Series\r\nDUE:20260105T090000Z\r\nRRULE:FREQ=DAILY;COUNT=3\r\n"
            ."RELATED-TO;RELTYPE=PARENT:p-1\r\nRELATED-TO;RELTYPE=CHILD:c-1\r\nEND:VTODO\r\n"
            ."BEGIN:VTODO\r\nUID:m-1\r\nDTSTAMP:20260101T000000Z\r\nRECURRENCE-ID:20260106T090000Z\r\n"
            ."SUMMARY:Series (moved)\r\nDUE:20260106T100000Z\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        $taskId = $this->seedTaskViaPdo('bob', 'm-1.ics', $ics);
        $etag = (string) $this->tasksAs('bob')->task($taskId)->assertSucceeded()->json('etag');

        // Task/set refuses `icsProps`, so the REST case that also sent a raw RELATED-TO is gone.
        $this->tasksAs('bob')->replace($taskId, [
            'taskListIds' => [self::LIST => true],
            'title' => 'Series renamed',
        ], $etag)->assertSucceeded();

        $stored = $this->stored($taskId);
        $this->assertSame(1, substr_count($stored, "RELATED-TO;RELTYPE=PARENT:p-1\r\n"));
        $this->assertSame(1, substr_count($stored, "RELATED-TO;RELTYPE=CHILD:c-1\r\n"));
        $this->assertSame(2, substr_count($stored, 'RELATED-TO'));
    }

    /**
     * @param  array<string, mixed>  $body
     */
    private function create(array $body): TasksJmapResult
    {
        return $this->tasksAs('bob')->create(['taskListIds' => [self::LIST => true], ...$body])
            ->assertSucceeded();
    }

    /**
     * @param  array<string, mixed>  $body
     */
    private function patchTask(string $id, array $body): TasksJmapResult
    {
        return $this->tasksAs('bob')->patch($id, $body, $this->tasksAs('bob')->etag($id));
    }

    private function stored(string $taskId): string
    {
        $uri = str_contains($taskId, '#') ? strstr($taskId, '#', true) : $taskId;

        return (string) CalendarObject::query()->where('uri', $uri.'.ics')->firstOrFail()->calendardata;
    }

    /** A UID as a JSON path segment (dots would split it). */
    private function key(string $uid): string
    {
        return str_replace('.', '\.', $uid);
    }
}
