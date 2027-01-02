<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Models\Notification;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Notify\DocsThreadActivityNotify;
use App\Services\Threads\ThreadSubjectRegistry;
use Tests\Support\DocsTestFixtures;
use Tests\Support\InteractsWithJmapEventSource;
use Tests\Support\Threads\FakeThreadSubject;
use Tests\Support\Threads\ThreadsJmapClient;
use Tests\Support\Threads\ThreadsOverJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The JMAP ThreadEntry model (#3224): one type for Docs comments and for every
 * shared subject, with get, query, queryChanges, changes and set, and the
 * access each subject had over REST.
 *
 * Bob owns the document; alice may comment on it, carol may only view it, dave
 * cannot see it. Fake note "n1" lives in book "red": alice posts, carol reads.
 */
final class JmapThreadEntryTest extends WgwDatabaseTestCase
{
    use DocsTestFixtures;
    use InteractsWithJmapEventSource;
    use ThreadsOverJmap;

    private const PATH = '/users/bob/docs/plan.md';

    private const ULID = '01J6Y6M0R2V9GKJ4W1T8Q3ZB';

    private FakeThreadSubject $notes;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDocsFixtures();
        $this->seedDocFile('bob', 'plan.md', "# Plan\n\nInitial");
        $this->seedSharedTeamForEveryone();
        $this->seedWgwUser('dave', displayName: 'Dave');
        $this->withBearer($this->issueBearerTokenFor('bob'))->shareJmap('POST', '/api/v1/files/shares', [
            'path' => self::PATH,
            'kind' => 'member',
            'defaultAccess' => 'view',
            'shareWith' => ['alice' => ['access' => 'comment'], 'carol' => ['access' => 'view']],
        ])->assertCreated();
        $this->notes = new FakeThreadSubject;
        $this->notes->put('n1', 'red', 'principals/bob', ['bob' => true, 'alice' => true, 'carol' => false]);
        app(ThreadSubjectRegistry::class)->register($this->notes);
    }

    protected function tearDown(): void
    {
        $this->tearDownDocsFixtures();
        parent::tearDown();
    }

    public function test_session_advertises_the_threads_capability(): void
    {
        $session = $this->withBearer($this->issueBearerTokenFor('alice'))->getJson('/api/v1/jmap/session')->assertOk();

        $this->assertArrayHasKey('urn:wgw:jmap:threads', (array) $session->json('capabilities'));
        $this->assertContains('task', (array) $session->json('accounts.alice.accountCapabilities')['urn:wgw:jmap:threads']['subjectTypes']);
    }

    public function test_doc_comment_reply_reaction_and_resolve_round_trip(): void
    {
        $root = $this->threadsAs('alice')->post(ThreadsJmapClient::FILE, self::PATH, [
            'id' => $this->ulid('A1'),
            'kind' => 'comment',
            'body' => 'please clarify',
            'anchorText' => 'Plan',
            'anchorFrom' => 0,
            'anchorTo' => 4,
        ])->assertSucceeded();
        $root->assertJsonPath('id', $this->ulid('A1'))
            ->assertJsonPath('subjectType', 'file')
            ->assertJsonPath('subjectId', self::PATH)
            ->assertJsonPath('kind', 'comment')
            ->assertJsonPath('resolved', false)
            ->assertJsonPath('author.username', 'alice');
        $this->assertSame(1, Notification::query()->where('principal', 'bob')->where('action', DocsThreadActivityNotify::ACTION)->count());

        $this->threadsAs('bob')->post(ThreadsJmapClient::FILE, self::PATH, ['id' => $this->ulid('A2'), 'body' => 'on it', 'parentId' => $this->ulid('A1')])
            ->assertJsonPath('kind', 'reply')
            ->assertJsonPath('parentId', $this->ulid('A1'));
        $this->threadsAs('bob')->react($this->ulid('A1'), '👍')->assertJsonPath('reactions.0.authors', ['bob']);
        $this->threadsAs('bob')->set(['update' => [$this->ulid('A1') => ['resolved' => true]]], 'updated', $this->ulid('A1'))
            ->assertJsonPath('resolved', true);

        $thread = $this->threadsAs('carol')->thread(ThreadsJmapClient::FILE, self::PATH)->assertSucceeded();
        $thread->assertJsonPath('canPost', false)
            ->assertJsonPath('list.0.id', $this->ulid('A1'))
            ->assertJsonPath('list.1.id', $this->ulid('A2'));
        $this->threadsAs('alice')->thread(ThreadsJmapClient::FILE, self::PATH)->assertJsonPath('canPost', true);
    }

    public function test_doc_thread_is_closed_to_who_may_not_see_or_comment(): void
    {
        $this->threadsAs('bob')->post(ThreadsJmapClient::FILE, self::PATH, ['id' => $this->ulid('B1'), 'body' => 'mine'])->assertSucceeded();

        $this->threadsAs('dave')->thread(ThreadsJmapClient::FILE, self::PATH)->assertSetError('forbidden');
        $this->threadsAs('dave')->get([$this->ulid('B1')])->assertSetError('notFound');
        $this->threadsAs('dave')->react($this->ulid('B1'), '👍')->assertSetError('notFound');
        $this->threadsAs('dave')->post(ThreadsJmapClient::FILE, self::PATH, ['id' => $this->ulid('B2'), 'body' => 'x'])->assertSetError('notFound');
        $this->threadsAs('carol')->post(ThreadsJmapClient::FILE, self::PATH, ['id' => $this->ulid('B3'), 'body' => 'x'])->assertSetError('forbidden');
        $this->threadsAs('carol')->react($this->ulid('B1'), '👍')->assertSetError('forbidden');
        $this->threadsAs('bob')->delete($this->ulid('B1'))->assertSetError('forbidden');

        $this->assertSame(1, $this->threadsAs('bob')->thread(ThreadsJmapClient::FILE, self::PATH)->json('total'));
    }

    public function test_shared_subject_post_edit_react_delete_and_access(): void
    {
        $root = $this->threadsAs('alice')->post('fakenote', 'n1', ['id' => $this->ulid('C1'), 'body' => 'Hello @bob', 'mentions' => [['id' => 'bob'], ['id' => 'dave']]])
            ->assertSucceeded();
        $root->assertJsonPath('subjectType', 'fakenote')
            ->assertJsonPath('subjectId', 'n1')
            ->assertJsonPath('mentions', [['id' => 'bob', 'displayName' => 'Bob']])
            ->assertJsonPath('resolved', null);
        $this->threadsAs('alice')->post('fakenote', 'n1', ['id' => $this->ulid('C1'), 'body' => 'Hello @bob'])->assertJsonPath('id', $this->ulid('C1'));
        $this->threadsAs('alice')->edit($this->ulid('C1'), 'Hello again')->assertJsonPath('body', 'Hello again');
        $this->threadsAs('bob')->react($this->ulid('C1'), '🎉')->assertJsonPath('reactions.0.authors', ['bob']);
        $this->threadsAs('bob')->edit($this->ulid('C1'), 'Not mine')->assertSetError('forbidden');
        $this->threadsAs('carol')->post('fakenote', 'n1', ['id' => $this->ulid('C2'), 'body' => 'read only'])->assertSetError('forbidden');
        $this->threadsAs('dave')->get([$this->ulid('C1')])->assertSetError('notFound');
        $this->threadsAs('dave')->entries('fakenote', 'n1')->assertSetError('forbidden');
        $this->threadsAs('alice')->post('fakenote', 'n1', ['body' => 'stale', 'scopeId' => 'book-blue'])->assertSetError('wgw:subjectMoved');

        $this->threadsAs('alice')->delete($this->ulid('C1'))->assertSucceeded()->assertJsonPath('body', null);
        $this->assertNotNull($this->threadsAs('carol')->get([$this->ulid('C1')])->json('deletedAt'));
        $this->threadsAs('carol')->entries('fakenote', 'n1')->assertJsonPath('canPost', false)->assertJsonCount(1, 'list');
    }

    public function test_entries_of_a_moved_subject_leave_its_new_thread(): void
    {
        $this->threadsAs('alice')->post('fakenote', 'n1', ['id' => $this->ulid('D1'), 'body' => 'before'])->assertSucceeded();
        $this->notes->move('n1', 'blue');

        $this->threadsAs('alice')->get([$this->ulid('D1')])->assertSetError('notFound');
        $this->threadsAs('alice')->edit($this->ulid('D1'), 'after')->assertSetError('notFound');
        $this->threadsAs('alice')->entries('fakenote', 'n1')->assertJsonCount(0, 'list');
    }

    public function test_query_changes_report_new_and_changed_entries(): void
    {
        $state = (string) $this->threadsAs('bob')->thread('fakenote', 'n1')->json('state');
        $this->threadsAs('alice')->post('fakenote', 'n1', ['id' => $this->ulid('E1'), 'body' => 'one'])->assertSucceeded();
        $this->threadsAs('alice')->post('fakenote', 'n1', ['id' => $this->ulid('E2'), 'body' => 'two'])->assertSucceeded();

        $changes = $this->threadsAs('bob')->changes('fakenote', 'n1', $state)->assertSucceeded();
        $changes->assertJsonPath('added', [['id' => $this->ulid('E1'), 'index' => 0], ['id' => $this->ulid('E2'), 'index' => 1]]);
        $this->threadsAs('bob')->changes('fakenote', 'n1', (string) $changes->json('newQueryState'))->assertJsonPath('added', []);
        $this->threadsAs('bob')->changes('fakenote', 'n1', 'garbage')->assertSetError('cannotCalculateChanges');

        $docState = (string) $this->threadsAs('carol')->thread(ThreadsJmapClient::FILE, self::PATH)->json('state');
        $this->threadsAs('alice')->post(ThreadsJmapClient::FILE, self::PATH, ['id' => $this->ulid('E3'), 'body' => 'doc'])->assertSucceeded();
        $this->threadsAs('carol')->changes(ThreadsJmapClient::FILE, self::PATH, $docState)->assertJsonPath('changed', [$this->ulid('E3')]);
    }

    public function test_query_pages_never_exceed_what_one_get_accepts(): void
    {
        $this->threadsAs('alice')->post('fakenote', 'n1', ['id' => $this->ulid('P1'), 'body' => 'one'])->assertSucceeded();
        $filter = ['subjectType' => 'fakenote', 'subjectId' => 'n1'];

        foreach ([[], ['limit' => 100000]] as $window) {
            [$answer, $error] = $this->threadsAs('alice')->call('ThreadEntry/query', ['filter' => $filter] + $window);
            $this->assertNull($error);
            $this->assertSame(JmapCapabilities::MAX_OBJECTS_IN_GET, $answer['limit'] ?? null);
            $this->assertSame([$this->ulid('P1')], $answer['ids'] ?? null);
        }
    }

    public function test_every_write_moves_the_account_state_and_changes_list_it(): void
    {
        $bob = $this->threadsAs('bob');
        $before = $bob->state();
        $this->threadsAs('alice')->post('fakenote', 'n1', ['id' => $this->ulid('F1'), 'body' => 'note'])->assertSucceeded();
        $this->threadsAs('alice')->post(ThreadsJmapClient::FILE, self::PATH, ['id' => $this->ulid('F2'), 'body' => 'doc'])->assertSucceeded();
        $after = $bob->state();
        $this->assertNotSame($before, $after);

        $changes = $bob->accountChanges($before)->assertSucceeded();
        $ids = [...(array) $changes->json('created'), ...(array) $changes->json('updated')];
        sort($ids);
        $this->assertSame([$this->ulid('F1'), $this->ulid('F2')], $ids);
        $changes->assertJsonPath('newState', $after);

        $this->threadsAs('alice')->react($this->ulid('F1'), '👍')->assertSucceeded();
        $bob->accountChanges($after)->assertJsonPath('updated', [$this->ulid('F1')]);
        $this->assertSame($bob->state(), $this->pushState('bob'));
    }

    public function test_account_state_ignores_threads_the_user_cannot_read(): void
    {
        $dave = $this->threadsAs('dave');
        $before = $dave->state();
        $this->threadsAs('alice')->post('fakenote', 'n1', ['id' => $this->ulid('G1'), 'body' => 'note'])->assertSucceeded();
        $this->threadsAs('bob')->post(ThreadsJmapClient::FILE, self::PATH, ['id' => $this->ulid('G2'), 'body' => 'doc'])->assertSucceeded();

        $this->assertSame($before, $dave->state());
        $dave->accountChanges($before)->assertJsonPath('created', [])->assertJsonPath('updated', []);
    }

    private function pushState(string $username): ?string
    {
        $stream = $this->readEventSource($this->issueBearerTokenFor($username), 'ThreadEntry');

        return $this->changedStates($stream, $username)['ThreadEntry'] ?? null;
    }

    private function ulid(string $suffix): string
    {
        return self::ULID.$suffix;
    }
}
