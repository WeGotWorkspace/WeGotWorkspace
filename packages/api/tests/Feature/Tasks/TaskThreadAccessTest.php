<?php

declare(strict_types=1);

namespace Tests\Feature\Tasks;

use App\Models\ThreadIndex;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\Threads\TaskThreadFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Who reads and writes a task thread (#2173, spec.md "Thread API", Access).
 * bob owns "Groceries", alice writes, carol reads, dave sees nothing.
 */
final class TaskThreadAccessTest extends WgwDatabaseTestCase
{
    use TasksOverJmap;
    use TaskThreadFixtures;

    private string $listId;

    private string $taskId;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTaskThreads();
        $this->listId = $this->groceries();
        $this->taskId = $this->createTask('bob', $this->listId, 'Milk');
    }

    public function test_writer_and_reader_see_the_same_thread(): void
    {
        $this->comment('alice', $this->taskId, 'Oat milk?', ['scopeId' => $this->listIdFor('alice', 'Groceries')])->assertSucceeded();

        $this->taskThread('bob')->entries('task', $this->taskId)
            ->assertJsonPath('canPost', true)
            ->assertJsonPath('list.0.body', 'Oat milk?')
            ->assertJsonPath('list.0.author.displayName', 'Alice');
        $this->taskThread('carol')->entries('task', $this->taskId)
            ->assertJsonPath('canPost', false)
            ->assertJsonPath('list.0.body', 'Oat milk?');
    }

    public function test_every_thread_method_refuses_without_list_access(): void
    {
        $entryId = (string) $this->comment('bob', $this->taskId, 'Private to the list')->assertSucceeded()->json('id');
        $dave = $this->taskThread('dave');
        $state = (string) $this->taskThread('bob')->entries('task', $this->taskId)->json('state');

        $dave->entries('task', $this->taskId)->assertSetError('forbidden');
        $dave->changes('task', $this->taskId, $state)->assertSetError('forbidden');
        $dave->post('task', $this->taskId, ['id' => $this->ulid(), 'body' => 'x'])->assertSetError('notFound');
        $dave->edit($entryId, 'x')->assertSetError('notFound');
        $dave->delete($entryId)->assertSetError('notFound');
        $dave->react($entryId, '👍')->assertSetError('notFound');
        $dave->get([$entryId])->assertSetError('notFound');
        $this->assertSame(1, $this->entryCount());
    }

    public function test_read_only_sharee_reads_but_every_write_is_forbidden(): void
    {
        $entryId = (string) $this->comment('alice', $this->taskId, 'Root')->assertSucceeded()->json('id');
        $carol = $this->taskThread('carol');

        $this->comment('carol', $this->taskId, 'Can I?')->assertSetError('forbidden');
        $this->comment('carol', $this->taskId, 'Stale too', ['scopeId' => 'elsewhere'])->assertSetError('forbidden');
        $carol->react($entryId, '👍')->assertSetError('forbidden');
        $carol->edit($entryId, 'x')->assertSetError('forbidden');
        $carol->delete($entryId)->assertSetError('forbidden');

        $this->assertSame(1, $this->entryCount());
        $this->assertCount(1, $this->entries('carol', $this->taskId));
    }

    public function test_read_only_retry_of_the_callers_own_ulid_succeeds_or_is_already_stored(): void
    {
        $errands = $this->createList('bob', 'Errands');
        $this->tasksAs('bob')->updateTaskList($errands, ['shareWith' => ['carol' => ['mayWriteAll' => false]]])->assertSucceeded();
        $this->tasksAs('bob')->updateTaskList($this->listId, ['shareWith' => ['carol' => ['mayWriteAll' => true]]])->assertSucceeded();
        $id = $this->ulid();
        $this->comment('carol', $this->taskId, 'Written with write access', ['id' => $id])->assertSucceeded();
        $this->tasksAs('bob')->updateTaskList($this->listId, ['shareWith' => ['carol' => ['mayWriteAll' => false]]])->assertSucceeded();

        $this->comment('carol', $this->taskId, 'Written with write access', ['id' => $id])->assertJsonPath('id', $id);

        $this->moveTask('bob', $this->taskId, $errands)->assertSucceeded();
        $this->comment('carol', $this->taskId, 'Written with write access', ['id' => $id])->assertSetError('wgw:alreadyStored');
        $this->comment('carol', $this->taskId, 'New one', ['scopeId' => $this->listIdFor('carol', 'Groceries')])->assertSetError('forbidden');
        $this->assertSame(1, ThreadIndex::query()->where('kind', '!=', 'activity')->count());
    }

    public function test_moved_task_shows_a_fresh_thread_to_the_new_audience(): void
    {
        $this->comment('alice', $this->taskId, 'For the shared list only')->assertSucceeded();
        $private = $this->createList('bob', 'Private');

        $this->moveTask('bob', $this->taskId, $private)->assertSucceeded();

        $entries = $this->entries('bob', $this->taskId);
        $this->assertSame(['activity'], array_column($entries, 'kind'));
        $this->assertSame(['field' => 'moved'], $entries[0]['activity']);
        $this->taskThread('alice')->entries('task', $this->taskId)->assertSetError('forbidden');
    }

    public function test_entry_from_another_list_is_not_found_and_is_not_written(): void
    {
        $old = (string) $this->comment('bob', $this->taskId, 'Left behind')->assertSucceeded()->json('id');
        $private = $this->createList('bob', 'Private');
        $this->moveTask('bob', $this->taskId, $private)->assertSucceeded();
        $before = $this->entryCount();
        $bob = $this->taskThread('bob');

        $bob->react($old, '👍')->assertSetError('notFound');
        $bob->edit($old, 'Edited')->assertSetError('notFound');
        $bob->delete($old)->assertSetError('notFound');
        $this->comment('bob', $this->taskId, 'Reply to the past', ['parentId' => $old])->assertSetError('invalidProperties');

        $this->assertSame($before, $this->entryCount());
    }

    public function test_activity_entries_are_read_only(): void
    {
        $private = $this->createList('bob', 'Private');
        $this->moveTask('bob', $this->taskId, $private)->assertSucceeded();
        $activity = (string) $this->entries('bob', $this->taskId)[0]['id'];
        $bob = $this->taskThread('bob');

        $bob->edit($activity, 'x')->assertSetError('wgw:conflict');
        $bob->delete($activity)->assertSetError('wgw:conflict');
        $bob->react($activity, '👍')->assertSetError('wgw:conflict');
        $this->comment('bob', $this->taskId, 'Reply to activity', ['parentId' => $activity])->assertSetError('invalidProperties');
        $this->assertSame(['field' => 'moved'], $this->entries('bob', $this->taskId)[0]['activity']);
    }

    public function test_mentions_outside_the_list_audience_are_not_stored(): void
    {
        $this->comment('bob', $this->taskId, '@alice @dave', ['mentions' => [['id' => 'alice'], ['id' => 'dave']]])
            ->assertJsonPath('mentions', [['id' => 'alice', 'displayName' => 'Alice']])
            ->assertJsonPath('body', '@alice @dave');
    }
}
