<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Services\Threads\Jmap\ThreadEntryAccountState;
use App\Services\Threads\ThreadSubjectRegistry;
use Illuminate\Database\Events\QueryExecuted;
use Illuminate\Support\Facades\DB;
use Tests\Support\DocsTestFixtures;
use Tests\Support\Tasks\TasksJmapResult;
use Tests\Support\Threads\FakeThreadSubject;
use Tests\Support\Threads\ThreadsJmapClient;
use Tests\Support\Threads\ThreadsOverJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * What ThreadEntry reads cost (#3224 follow-up), counted in SQL queries:
 *
 * - The account state walks every place the user can read threads in. One batch walks it once
 *   for its reads, and a set + query + get walks it twice (oldState, newState), never three
 *   times: the get shares the set's newState.
 * - A queryChanges that finds nothing reads the change rows and a count, never the thread's
 *   stored objects, and answers the same `total` as ThreadEntry/query.
 *
 * Bob owns the document, alice may comment on it. Fake note "n1" lives in book "red".
 */
final class JmapThreadEntryReadCostTest extends WgwDatabaseTestCase
{
    use DocsTestFixtures;
    use ThreadsOverJmap;

    private const PATH = '/users/bob/docs/plan.md';

    private const ULID = '01J6Y6M0R2V9GKJ4W1T8Q3ZB';

    /** The query {@see ThreadEntryAccountState} runs once per walk of the places. */
    private const PLACES_WALK = 'MAX(modseq) AS top';

    /** @var list<string> */
    private array $queries = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDocsFixtures();
        $this->seedDocFile('bob', 'plan.md', "# Plan\n\nInitial");
        $this->seedSharedTeamForEveryone();
        $this->withBearer($this->issueBearerTokenFor('bob'))->shareJmap('POST', '/api/v1/files/shares', [
            'path' => self::PATH,
            'kind' => 'member',
            'defaultAccess' => 'view',
            'shareWith' => ['alice' => ['access' => 'comment']],
        ])->assertCreated();
        $notes = new FakeThreadSubject;
        $notes->put('n1', 'red', 'principals/bob', ['bob' => true, 'alice' => true]);
        app(ThreadSubjectRegistry::class)->register($notes);
        DB::listen(function (QueryExecuted $query): void {
            $this->queries[] = $query->sql;
        });
    }

    protected function tearDown(): void
    {
        $this->tearDownDocsFixtures();
        parent::tearDown();
    }

    public function test_one_batch_walks_the_account_places_once_for_its_reads(): void
    {
        $this->threadsAs('alice')->post('fakenote', 'n1', ['id' => $this->ulid('A1'), 'body' => 'hello'])->assertSucceeded();
        $client = $this->threadsAs('alice');
        $one = $this->queriesOf(fn () => $client->state(), self::PLACES_WALK);
        $this->assertGreaterThan(0, $one, 'The places walk must be visible in the queries.');

        $since = $client->state();
        $reads = $this->queriesOf(fn () => $client->request([
            ['ThreadEntry/changes', ['sinceState' => $since], 'c'],
            ['ThreadEntry/get', ['ids' => [$this->ulid('A1')]], 'g1'],
            ['ThreadEntry/get', ['ids' => []], 'g2'],
        ]), self::PLACES_WALK);

        $this->assertSame($one, $reads, 'changes + get + get walk the places once.');
    }

    public function test_set_query_get_walks_the_places_twice_and_get_sees_the_write(): void
    {
        $client = $this->threadsAs('alice');
        $one = $this->queriesOf(fn () => $client->state(), self::PLACES_WALK);
        $before = $client->state();

        $responses = [];
        $walks = $this->queriesOf(function () use ($client, &$responses): void {
            [$responses] = $client->request([
                ['ThreadEntry/set', ['create' => ['k1' => ['subjectType' => 'fakenote', 'subjectId' => 'n1', 'body' => 'hello']]], 's'],
                ['ThreadEntry/query', ['filter' => ['subjectType' => 'fakenote', 'subjectId' => 'n1']], 'q'],
                ['ThreadEntry/get', ['#ids' => ['resultOf' => 'q', 'name' => 'ThreadEntry/query', 'path' => '/ids']], 'g'],
            ]);
        }, self::PLACES_WALK);

        $this->assertSame(2 * $one, $walks, 'oldState and newState; the get shares newState (it walked three times before).');
        [$set, , $get] = $responses;
        $this->assertSame($before, $set['oldState']);
        $this->assertNotSame($set['oldState'], $set['newState'], 'newState must see the write.');
        $this->assertSame($set['newState'], $get['state']);
        $this->assertSame($set['newState'], $client->state(), 'The kept state is the one a fresh read answers.');
        $this->assertCount(1, $get['list']);
    }

    public function test_a_write_after_the_set_in_the_same_batch_moves_the_state_again(): void
    {
        $client = $this->threadsAs('alice');
        [$responses] = $client->request([
            ['ThreadEntry/set', ['create' => ['k1' => ['subjectType' => 'fakenote', 'subjectId' => 'n1', 'body' => 'one']]], 's1'],
            ['ThreadEntry/get', ['ids' => []], 'g1'],
            ['ThreadEntry/set', ['create' => ['k2' => ['subjectType' => 'fakenote', 'subjectId' => 'n1', 'body' => 'two']]], 's2'],
            ['ThreadEntry/get', ['ids' => []], 'g2'],
        ]);

        $this->assertSame($responses[0]['newState'], $responses[1]['state']);
        $this->assertSame($responses[1]['state'], $responses[2]['oldState']);
        $this->assertNotSame($responses[2]['oldState'], $responses[2]['newState']);
        $this->assertSame($responses[2]['newState'], $responses[3]['state']);
    }

    public function test_query_changes_with_nothing_new_never_reads_a_doc_thread(): void
    {
        $alice = $this->threadsAs('alice');
        $alice->post(ThreadsJmapClient::FILE, self::PATH, ['id' => $this->ulid('B1'), 'kind' => 'comment', 'body' => 'root', 'anchorText' => 'Plan', 'anchorFrom' => 0, 'anchorTo' => 4])->assertSucceeded();
        $alice->post(ThreadsJmapClient::FILE, self::PATH, ['id' => $this->ulid('B2'), 'body' => 'reply', 'parentId' => $this->ulid('B1')])->assertSucceeded();
        $this->threadsAs('bob')->post(ThreadsJmapClient::FILE, self::PATH, ['id' => $this->ulid('B3'), 'kind' => 'comment', 'body' => 'second', 'anchorText' => 'Initial', 'anchorFrom' => 6, 'anchorTo' => 13])->assertSucceeded();
        $thread = $alice->thread(ThreadsJmapClient::FILE, self::PATH)->assertSucceeded();
        $this->assertSame(3, $thread->json('total'));

        $this->assertNothingNewIsCheap($alice, ThreadsJmapClient::FILE, self::PATH, (string) $thread->json('state'), 3);
    }

    public function test_query_changes_with_nothing_new_never_reads_a_shared_thread(): void
    {
        $alice = $this->threadsAs('alice');
        $alice->post('fakenote', 'n1', ['id' => $this->ulid('C1'), 'body' => 'one'])->assertSucceeded();
        $alice->post('fakenote', 'n1', ['id' => $this->ulid('C2'), 'body' => 'two'])->assertSucceeded();
        $thread = $alice->thread('fakenote', 'n1')->assertSucceeded();
        $this->assertSame(2, $thread->json('total'));

        $this->assertNothingNewIsCheap($alice, 'fakenote', 'n1', (string) $thread->json('state'), 2);
    }

    public function test_query_changes_with_nothing_new_on_an_empty_thread_answers_zero(): void
    {
        $alice = $this->threadsAs('alice');
        foreach ([[ThreadsJmapClient::FILE, self::PATH], ['fakenote', 'n1']] as [$type, $id]) {
            $state = (string) $alice->thread($type, $id)->assertSucceeded()->json('state');
            $alice->changes($type, $id, $state)->assertSucceeded()->assertJsonPath('total', 0)->assertJsonPath('added', []);
        }
    }

    public function test_query_changes_after_a_change_still_reads_the_thread_for_the_index(): void
    {
        $alice = $this->threadsAs('alice');
        $alice->post('fakenote', 'n1', ['id' => $this->ulid('D1'), 'body' => 'one'])->assertSucceeded();
        $state = (string) $alice->thread('fakenote', 'n1')->json('state');
        $alice->post('fakenote', 'n1', ['id' => $this->ulid('D2'), 'body' => 'two'])->assertSucceeded();

        $answer = null;
        $reads = $this->queriesOf(function () use ($alice, $state, &$answer): void {
            $answer = $alice->changes('fakenote', 'n1', $state)->assertSucceeded();
        }, 'calendardata');

        $this->assertInstanceOf(TasksJmapResult::class, $answer);
        $answer->assertJsonPath('total', 2)
            ->assertJsonPath('removed', [$this->ulid('D2')])
            ->assertJsonPath('added', [['id' => $this->ulid('D2'), 'index' => 1]]);
        $this->assertGreaterThan(0, $reads, 'A change still places the changed entries in the thread.');
    }

    private function assertNothingNewIsCheap(ThreadsJmapClient $client, string $type, string $id, string $state, int $total): void
    {
        $answer = null;
        $all = $this->queriesOf(function () use ($client, $type, $id, $state, &$answer): void {
            $answer = $client->changes($type, $id, $state)->assertSucceeded();
        });
        $this->assertInstanceOf(TasksJmapResult::class, $answer);
        $objectReads = count(array_filter($this->queries, static fn (string $sql): bool => str_contains($sql, 'calendardata') || preg_match('/select \* from "?\w*calendarobjects"?/i', $sql) === 1));

        $answer->assertJsonPath('total', $total)
            ->assertJsonPath('removed', [])
            ->assertJsonPath('added', [])
            ->assertJsonPath('newQueryState', $state);
        $this->assertSame(0, $objectReads, 'Nothing changed: no stored thread object is read. Queries: '.implode("\n", $this->queries));
        $this->assertGreaterThan(0, $all);
    }

    /** Queries `$run` sends, all of them or those whose SQL contains `$needle`. */
    private function queriesOf(callable $run, ?string $needle = null): int
    {
        $this->queries = [];
        $run();

        return $needle === null
            ? count($this->queries)
            : count(array_filter($this->queries, static fn (string $sql): bool => str_contains($sql, $needle)));
    }

    private function ulid(string $suffix): string
    {
        return self::ULID.$suffix;
    }
}
