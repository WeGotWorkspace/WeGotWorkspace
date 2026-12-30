<?php

declare(strict_types=1);

namespace Tests\Feature\Threads;

use App\Models\ThreadIndex;
use App\Services\Threads\ThreadLifecycle;
use App\Services\Threads\ThreadSubjectRegistry;
use Tests\Support\Tasks\TasksJmapResult;
use Tests\Support\Threads\FakeThreadSubject;
use Tests\Support\Threads\TaskThreadFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The shared thread layer with a subject type that is not a task (#2173,
 * plan.md "The shared thread layer has no task code"), plus the API rules
 * every subject type gets: idempotent posts, the post order, arrival order.
 *
 * Note "n1" lives in book "red", owned by bob; alice may post, carol only reads.
 */
final class ThreadServiceWithFakeSubjectTest extends WgwDatabaseTestCase
{
    use TaskThreadFixtures;

    private FakeThreadSubject $notes;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTasksFixtures();
        $this->seedWgwUser('dave', displayName: 'Dave');
        $this->notes = new FakeThreadSubject;
        $this->notes->put('n1', 'red', 'principals/bob', ['bob' => true, 'alice' => true, 'carol' => false]);
        app(ThreadSubjectRegistry::class)->register($this->notes);
    }

    public function test_post_list_and_react_work_for_a_non_task_subject(): void
    {
        $root = $this->postNote('alice', 'n1', 'Hello @bob', ['mentions' => [['id' => 'bob'], ['id' => 'dave']]])->assertSucceeded()->json();
        $this->postNote('bob', 'n1', 'Hi', ['parentId' => $root['id']])->assertJsonPath('kind', 'reply');
        $this->taskThread('bob')->react($root['id'], '👍')
            ->assertJsonPath('reactions.0.authors', ['bob']);

        $page = $this->read('carol', 'n1');
        $page->assertJsonPath('canPost', false)
            ->assertJsonPath('list.0.author.displayName', 'Alice')
            ->assertJsonPath('list.0.kind', 'comment')
            ->assertJsonPath('list.0.mentions', [['id' => 'bob', 'displayName' => 'Bob']])
            ->assertJsonPath('list.1.parentId', $root['id']);
        $this->assertSame('fakenote', ThreadIndex::query()->value('subject_type'));
        $this->read('dave', 'n1')->assertSetError('forbidden');
        $this->taskThread('bob')->entries('nosuchtype', 'n1')->assertSetError('forbidden');
        $this->taskThread('bob')->post('nosuchtype', 'n1', ['body' => 'x'])->assertSetError('notFound');
    }

    public function test_post_with_the_same_ulid_twice_stores_one_entry(): void
    {
        $id = $this->ulid();
        $this->postNote('alice', 'n1', 'Once', ['id' => $id])->assertSucceeded();
        $this->postNote('alice', 'n1', 'Once', ['id' => $id])->assertJsonPath('id', $id);

        $this->assertSame(1, $this->entryCount());
    }

    public function test_post_with_a_stale_scope_id_is_subject_moved_and_stores_nothing(): void
    {
        $this->postNote('alice', 'n1', 'Moved meanwhile', ['scopeId' => 'book-blue'])
            ->assertSetError('wgw:subjectMoved');
        $this->postNote('alice', 'n1', 'Same place', ['scopeId' => 'book-red'])->assertSucceeded();

        $this->assertSame(1, $this->entryCount());
    }

    public function test_retry_of_a_stored_id_after_a_move_is_already_stored_and_writes_nothing(): void
    {
        $id = $this->ulid();
        $this->postNote('alice', 'n1', 'Before the move', ['id' => $id])->assertSucceeded();
        $this->notes->move('n1', 'blue');

        $this->postNote('alice', 'n1', 'Before the move', ['id' => $id, 'scopeId' => 'book-red'])
            ->assertSetError('wgw:alreadyStored');
        $this->assertSame([], $this->read('alice', 'n1')->json('list'));
        $this->assertSame(1, $this->entryCount());
    }

    public function test_a_ulid_taken_by_another_person_gets_a_fresh_id(): void
    {
        $id = $this->ulid();
        $this->postNote('alice', 'n1', 'Mine', ['id' => $id])->assertSucceeded();

        $fresh = $this->postNote('bob', 'n1', 'Also mine', ['id' => $id])->assertSucceeded()->json('id');

        $this->assertNotSame($id, $fresh);
        $this->assertSame(2, $this->entryCount());
    }

    public function test_entries_sort_by_arrival_not_by_ulid_time(): void
    {
        $this->postNote('alice', 'n1', 'Written online', ['id' => '01J6Y6M0R2V9GKJ4W1T8Q3ZZZZ'])->assertSucceeded();
        $this->postNote('alice', 'n1', 'Written offline long ago', ['id' => '01A00000000000000000000000'])->assertSucceeded();

        $bodies = array_column((array) $this->read('bob', 'n1')->json('list'), 'body');
        $this->assertSame(['Written online', 'Written offline long ago'], $bodies);
    }

    public function test_read_only_reader_is_forbidden_every_write_and_writes_nothing(): void
    {
        $root = $this->postNote('alice', 'n1', 'Root')->assertSucceeded()->json('id');
        $before = $this->entryCount();

        $carol = $this->taskThread('carol');
        $this->postNote('carol', 'n1', 'Nope')->assertSetError('forbidden');
        $carol->react($root, '👍')->assertSetError('forbidden');
        $carol->edit($root, 'x')->assertSetError('forbidden');
        $carol->delete($root)->assertSetError('forbidden');

        $this->assertSame($before, $this->entryCount());
        $this->read('bob', 'n1')->assertJsonPath('list.0.reactions', []);
    }

    public function test_reply_to_a_reply_or_to_another_key_is_invalid(): void
    {
        $root = $this->postNote('alice', 'n1', 'Root')->assertSucceeded()->json('id');
        $reply = $this->postNote('bob', 'n1', 'Reply', ['parentId' => $root])->assertSucceeded()->json('id');
        $this->notes->put('n2', 'red', 'principals/bob', ['alice' => true]);

        $this->postNote('alice', 'n1', 'Deeper', ['parentId' => $reply])->assertSetError('invalidProperties');
        $this->postNote('alice', 'n2', 'Elsewhere', ['parentId' => $root])->assertSetError('invalidProperties');
        $this->assertSame(2, $this->entryCount());
    }

    public function test_only_the_author_edits_and_deletes_and_delete_leaves_a_tombstone(): void
    {
        $root = $this->postNote('alice', 'n1', 'Typo')->assertSucceeded()->json('id');
        $this->postNote('bob', 'n1', 'Reply', ['parentId' => $root])->assertSucceeded();

        $alice = $this->taskThread('alice');
        $this->taskThread('bob')->edit($root, 'Hijack')->assertSetError('forbidden');
        $alice->edit($root, 'Fixed')
            ->assertJsonPath('body', 'Fixed')
            ->assertJsonPath('editedAt', fn ($value) => is_string($value));
        $alice->delete($root)->assertJsonPath('body', null);
        $alice->delete($root)->assertSucceeded();
        $alice->edit($root, 'Back')->assertSetError('wgw:conflict');

        $list = $this->read('bob', 'n1')->json('list');
        $this->assertCount(2, $list);
        $this->assertNotNull($list[0]['deletedAt']);
    }

    public function test_changes_return_entries_changed_since_a_state(): void
    {
        $first = $this->postNote('alice', 'n1', 'One')->assertSucceeded()->json('id');
        $state = (string) $this->read('bob', 'n1')->json('state');
        $second = $this->postNote('bob', 'n1', 'Two')->assertSucceeded()->json('id');
        $this->taskThread('bob')->react($first, '🎉')->assertSucceeded();

        $carol = $this->taskThread('carol');
        $changes = $carol->changes(FakeThreadSubject::TYPE, 'n1', $state)->assertSucceeded();
        $this->assertEqualsCanonicalizing([$first, $second], $changes->json('changed'));
        $carol->changes(FakeThreadSubject::TYPE, 'n1', (string) $changes->json('newQueryState'))
            ->assertJsonPath('changed', []);
    }

    public function test_thread_full_is_refused(): void
    {
        $this->postNote('alice', 'n1', 'One')->assertSucceeded();
        $rows = ThreadIndex::query()->firstOrFail()->toArray();
        unset($rows['id']);
        $filler = [];
        for ($i = 1; $i < 5000; $i++) {
            $filler[] = [...$rows, 'uid' => 'F'.str_pad((string) $i, 25, '0', STR_PAD_LEFT)];
        }
        foreach (array_chunk($filler, 500) as $chunk) {
            ThreadIndex::query()->insert($chunk);
        }

        $this->postNote('alice', 'n1', 'Too many')->assertSetError('wgw:threadFull');
    }

    public function test_scope_deleted_keeps_other_subject_types_in_the_same_scope(): void
    {
        $this->postNote('alice', 'n1', 'Fake note comment')->assertSucceeded();
        $row = ThreadIndex::query()->firstOrFail();
        $row->replicate()->fill(['uid' => $this->ulid(), 'subject_type' => 'other', 'created_at' => $row->created_at])->save();

        app(ThreadLifecycle::class)->scopeDeleted('other', 'red');

        $this->assertSame(['fakenote'], ThreadIndex::query()->pluck('subject_type')->all());
        $this->assertCount(1, $this->read('bob', 'n1')->json('list'));

        app(ThreadLifecycle::class)->scopeDeleted('fakenote', 'red');
        $this->assertSame([], $this->read('bob', 'n1')->json('list'));
    }

    /**
     * @param  array<string, mixed>  $extra
     */
    private function postNote(string $username, string $noteId, string $body, array $extra = []): TasksJmapResult
    {
        return $this->taskThread($username)->post(FakeThreadSubject::TYPE, $noteId, ['id' => $extra['id'] ?? $this->ulid(), 'body' => $body, ...$extra]);
    }

    /** ThreadEntry/query + /get of one fake note's thread. */
    private function read(string $username, string $noteId): TasksJmapResult
    {
        return $this->taskThread($username)->entries(FakeThreadSubject::TYPE, $noteId);
    }
}
