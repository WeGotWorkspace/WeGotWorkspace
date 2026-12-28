<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use Tests\Support\InteractsWithJmapEventSource;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\Threads\TaskThreadFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The `ThreadEntry` push type (#2581, Epic #2173 chunk C): a task comment moves the state of
 * everyone who can read the task's list, and of nobody else. bob owns "Groceries" (alice writes,
 * carol reads) and his private "Secret"; dave sees nothing.
 */
final class JmapPushThreadEntryStateTest extends WgwDatabaseTestCase
{
    use InteractsWithJmapEventSource;
    use TasksOverJmap;
    use TaskThreadFixtures;

    private string $groceries = '';

    private string $secret = '';

    private string $groceriesTask = '';

    private string $secretTask = '';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTaskThreads();
        $this->groceries = $this->groceries();
        $this->secret = $this->createList('bob', 'Secret');
        $this->groceriesTask = $this->createTask('bob', $this->groceries, 'Milk');
        $this->secretTask = $this->createTask('bob', $this->secret, 'Diary');
    }

    public function test_the_type_is_served_with_a_state_for_every_user(): void
    {
        $stream = $this->readEventSource($this->issueBearerTokenFor('dave'), 'ThreadEntry');

        $this->assertSame(['ThreadEntry'], array_keys($this->changedStates($stream, 'dave')));
    }

    public function test_a_comment_rings_everyone_who_reads_the_list_and_nobody_else(): void
    {
        $alice = $this->firstId('alice');
        $carol = $this->firstId('carol');
        $dave = $this->firstId('dave');

        $this->comment('bob', $this->groceriesTask, 'Oat milk?')->assertCreated();

        $this->assertChanged('alice', $alice);
        $this->assertChanged('carol', $carol);
        $this->assertNothingChanged('dave', $dave);
    }

    public function test_a_comment_in_a_list_the_user_cannot_read_does_not_ring_even_in_the_same_pool(): void
    {
        $this->comment('bob', $this->groceriesTask, 'Seed the pool')->assertCreated();
        $alice = $this->firstId('alice');
        $carol = $this->firstId('carol');

        $this->comment('bob', $this->secretTask, 'Private')->assertCreated();

        $this->assertNothingChanged('alice', $alice);
        $this->assertNothingChanged('carol', $carol);
    }

    public function test_replies_edits_reactions_and_removals_ring_too(): void
    {
        $rootId = (string) $this->comment('bob', $this->groceriesTask, 'Root')->assertCreated()->json('id');
        $carol = $this->firstId('carol');

        $this->comment('alice', $this->groceriesTask, 'Reply', [
            'parentId' => $rootId,
            'scopeId' => $this->listIdFor('alice', 'Groceries'),
        ])->assertCreated();
        $carol = $this->assertChanged('carol', $carol);

        $this->asUser('bob')->patchJson($this->threadUrl($this->groceriesTask, 'entries/'.$rootId), ['body' => 'Edited'])->assertOk();
        $carol = $this->assertChanged('carol', $carol);

        $this->asUser('alice')->postJson($this->threadUrl($this->groceriesTask, 'entries/'.$rootId.'/reactions'), ['emoji' => '👍'])->assertOk();
        $carol = $this->assertChanged('carol', $carol);

        $this->asUser('bob')->deleteJson($this->threadUrl($this->groceriesTask, 'entries/'.$rootId))->assertSuccessful();
        $this->assertChanged('carol', $carol);
    }

    public function test_losing_access_to_the_list_changes_the_state_once(): void
    {
        $this->comment('bob', $this->groceriesTask, 'Seen')->assertCreated();
        $carol = $this->firstId('carol');

        $this->tasksAs('bob')->updateTaskList($this->groceries, ['shareWith' => ['carol' => null]])->assertSucceeded();

        $this->assertChanged('carol', $carol);
    }

    private function firstId(string $username): string
    {
        $id = $this->readEventSource($this->issueBearerTokenFor($username), 'ThreadEntry')['id'];
        $this->assertIsString($id);

        return $id;
    }

    /** Asserts that only `ThreadEntry` changed since `$id`; returns the new id. */
    private function assertChanged(string $username, string $id): string
    {
        $stream = $this->readEventSource($this->issueBearerTokenFor($username), 'ThreadEntry', $id);
        $this->assertSame(['ThreadEntry'], array_keys($this->changedStates($stream, $username)));
        $this->assertIsString($stream['id']);

        return $stream['id'];
    }

    private function assertNothingChanged(string $username, string $id): void
    {
        $this->assertSame("retry: 3000\n\n", $this->eventSource($this->issueBearerTokenFor($username), 'ThreadEntry', $id)->getContent());
    }
}
