<?php

declare(strict_types=1);

namespace Tests\Feature\Docs;

use App\Models\CalendarInstance;
use App\Models\CalendarObject;
use App\Models\Notification;
use App\Services\Docs\DocsThreadRepository;
use App\Services\Notify\DocsThreadActivityNotify;
use PHPUnit\Framework\Attributes\Group;
use Tests\Support\DocsTestFixtures;
use Tests\Support\Threads\ThreadsJmapClient;
use Tests\Support\Threads\ThreadsOverJmap;
use Tests\Support\WgwDatabaseTestCase;

#[Group('MySQLParity')]
final class DocsThreadsTest extends WgwDatabaseTestCase
{
    use DocsTestFixtures;
    use ThreadsOverJmap;

    private const ULID_PREFIX = '01J6Y6M0R2V9GKJ4W1T8Q3ZB';

    private const PATH = '/users/bob/docs/plan.md';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDocsFixtures();
        $this->seedDocFile('bob', 'plan.md', "# Plan\n\nInitial");
        // Users here share with each other; Epic #1915 only lets colleagues share.
        $this->seedSharedTeamForEveryone();
    }

    protected function tearDown(): void
    {
        $this->tearDownDocsFixtures();
        parent::tearDown();
    }

    public function test_owner_create_list_reply_and_reload(): void
    {
        $rootId = $this->ulid('AA');
        $created = $this->bob()->createDocThread(self::PATH, [
            'id' => $rootId,
            'kind' => 'comment',
            'body' => 'please clarify',
            'anchorText' => 'Plan',
            'anchorFrom' => 0,
            'anchorTo' => 4,
            'anchorOccurrence' => 0,
        ])->assertSucceeded()->json();

        $this->assertSame($rootId, $created['id']);
        $this->assertSame('comment', $created['kind']);
        $this->assertSame(self::PATH, $created['path']);
        $this->assertSame('bob', $created['createdBy']['id']);
        $this->assertSame('please clarify', $created['messages'][0]['body']);
        $this->assertFalse($created['resolved']);
        $this->assertFalse($created['archived']);

        $replyId = $this->ulid('AB');
        $this->bob()->replyDocThread(self::PATH, $rootId, [
            'id' => $replyId,
            'body' => 'working on it',
        ])->assertSucceeded();

        $list = $this->bob()->docThreads(self::PATH)->json('list');
        $this->assertCount(1, $list);
        $this->assertCount(2, $list[0]['messages']);
        $this->assertSame($replyId, $list[0]['messages'][1]['id']);
        $this->assertSame('working on it', $list[0]['messages'][1]['body']);

        $this->assertGreaterThan(0, CalendarObject::query()->where('uid', $rootId)->count());
        $reloaded = $this->bob()->docThreads(self::PATH)->json('list');
        $this->assertSame($rootId, $reloaded[0]['id']);
        $this->assertCount(2, $reloaded[0]['messages']);
    }

    public function test_comment_sharee_can_persist_view_only_cannot(): void
    {
        $this->asBob()->shareJmap('POST', '/api/v1/files/shares', [
            'path' => self::PATH,
            'kind' => 'member',
            'defaultAccess' => 'view',
            'shareWith' => [
                'alice' => ['access' => 'comment'],
                'carol' => ['access' => 'view'],
            ],
        ])->assertCreated();

        $rootId = $this->ulid('AC');
        $this->alice()->createDocThread(self::PATH, [
            'id' => $rootId,
            'kind' => 'comment',
            'body' => 'from comment grant',
            'anchorText' => 'Plan',
        ])->assertSucceeded();

        $this->assertSame(1, Notification::query()
            ->where('principal', 'bob')
            ->where('action', DocsThreadActivityNotify::ACTION)
            ->count());
        $this->assertSame(0, Notification::query()
            ->where('principal', 'alice')
            ->where('action', DocsThreadActivityNotify::ACTION)
            ->count());

        $this->assertSame(
            0,
            CalendarInstance::query()
                ->where('principaluri', 'principals/alice')
                ->where('uri', 'docs-threads')
                ->count(),
        );
        $bobPool = CalendarInstance::query()
            ->where('principaluri', 'principals/bob')
            ->where('uri', 'docs-threads')
            ->first();
        $this->assertNotNull($bobPool);
        $this->assertSame(
            0,
            CalendarInstance::query()
                ->where('calendarid', (int) $bobPool->calendarid)
                ->where('principaluri', '!=', 'principals/bob')
                ->count(),
        );

        $this->carol()->createDocThread(self::PATH, [
            'id' => $this->ulid('AD'),
            'kind' => 'comment',
            'body' => 'should fail',
            'anchorText' => 'Plan',
        ])->assertSetError('forbidden');

        $this->carol()->docThreads(self::PATH)
            ->assertJsonPath('list.0.id', $rootId);
    }

    public function test_suggestion_posted_event_and_archive_stays_in_list(): void
    {
        $rootId = $this->ulid('AE');
        $this->bob()->createDocThread(self::PATH, [
            'id' => $rootId,
            'kind' => 'suggestion',
            'changeId' => 'change-1',
            'body' => 'why this edit?',
        ])->assertSucceeded();

        // Owner is the actor — no self-notify for root suggestion.
        $this->assertSame(0, Notification::query()
            ->where('action', DocsThreadActivityNotify::ACTION)
            ->count());

        $this->bob()->patchDocThread(self::PATH, $rootId, [
            'archived' => true,
            'changeId' => 'change-1',
            'anchorText' => 'Insert hello',
            'anchorFrom' => 4,
            'anchorTo' => 9,
        ])->assertJsonPath('archived', true)
            ->assertJsonPath('anchorText', 'Insert hello')
            ->assertJsonPath('anchorFrom', 4)
            ->assertJsonPath('anchorTo', 9);

        $this->assertTrue(CalendarObject::query()->where('uid', $rootId)->exists());
        $list = $this->bob()->docThreads(self::PATH)->json('list');
        $this->assertCount(1, $list);
        $this->assertSame($rootId, $list[0]['id']);
        $this->assertTrue($list[0]['archived']);
        $this->assertSame('why this edit?', $list[0]['messages'][0]['body']);
    }

    public function test_idempotent_create_and_changes_feed(): void
    {
        $since = (string) $this->bob()->thread(ThreadsJmapClient::FILE, self::PATH)->json('state');
        $rootId = $this->ulid('AF');
        $this->bob()->createDocThread(self::PATH, [
            'id' => $rootId,
            'kind' => 'comment',
            'body' => 'first',
            'anchorText' => 'Plan',
        ])->assertSucceeded();
        $this->bob()->createDocThread(self::PATH, [
            'id' => $rootId,
            'kind' => 'comment',
            'body' => 'retry must not win',
            'anchorText' => 'Plan',
        ])->assertJsonPath('messages.0.body', 'first');

        $changes = $this->bob()->changes(ThreadsJmapClient::FILE, self::PATH, $since)->assertSucceeded()->json();
        $this->assertSame([$rootId], $changes['changed']);
        $this->assertNotSame($since, $changes['newQueryState']);
    }

    public function test_changes_walk_lists_a_new_thread_after_a_repeated_uri_in_the_first_page(): void
    {
        $oldId = $this->ulid('AH');
        $this->bob()->createDocThread(self::PATH, [
            'id' => $oldId,
            'kind' => 'comment',
            'body' => 'old',
            'anchorText' => 'Plan',
        ])->assertSucceeded();
        $since = (string) $this->bob()->thread(ThreadsJmapClient::FILE, self::PATH)->json('state');

        // More than one page of change rows, all on the same thread: Sabre dedupes by uri and would
        // report no more changes with a token just past the page.
        for ($i = 0; $i < DocsThreadRepository::CHANGES_PAGE_SIZE + 5; $i++) {
            $this->bob()->reactDocThread(self::PATH, $oldId, '👍')->assertSucceeded();
        }
        $newId = $this->ulid('AJ');
        $this->bob()->createDocThread(self::PATH, [
            'id' => $newId,
            'kind' => 'comment',
            'body' => 'new',
            'anchorText' => 'Plan',
        ])->assertSucceeded();

        // ThreadEntry/queryChanges walks every page of the repository's changes itself.
        $changed = $this->bob()->changes(ThreadsJmapClient::FILE, self::PATH, $since)->assertSucceeded()->json('changed');

        $this->assertContains($newId, $changed);
        $this->assertContains($oldId, $changed);
    }

    public function test_reactions_and_resolve(): void
    {
        $rootId = $this->ulid('AG');
        $this->bob()->createDocThread(self::PATH, [
            'id' => $rootId,
            'kind' => 'comment',
            'body' => 'root',
            'anchorText' => 'Plan',
        ])->assertSucceeded();

        $this->bob()->reactDocThread(self::PATH, $rootId, '👍')
            ->assertJsonPath('reactions.0.emoji', '👍')
            ->assertJsonPath('reactions.0.userIds.0', 'bob');

        $this->bob()->patchDocThread(self::PATH, $rootId, [
            'resolved' => true,
        ])->assertJsonPath('resolved', true);
    }

    public function test_suggestion_root_can_be_created_with_empty_body(): void
    {
        $rootId = $this->ulid('AK');
        $this->bob()->createDocThread(self::PATH, [
            'id' => $rootId,
            'kind' => 'suggestion',
            'changeId' => 'change-empty',
            'body' => '',
            'anchorText' => 'Replace draft',
        ])->assertJsonPath('id', $rootId)
            ->assertJsonPath('archived', false)
            ->assertJsonPath('anchorText', 'Replace draft')
            ->assertJsonPath('messages.0.body', '');
    }

    public function test_comment_root_with_empty_body_fails(): void
    {
        $this->bob()->createDocThread(self::PATH, [
            'id' => $this->ulid('AM'),
            'kind' => 'comment',
            'body' => '',
            'anchorText' => 'Plan',
        ])->assertSetError('invalidProperties', 'body is required.');
    }

    public function test_orphan_suggestions_are_archived_not_deleted(): void
    {
        $keep = $this->ulid('AH');
        $orphan = $this->ulid('AJ');
        $this->bob()->createDocThread(self::PATH, [
            'id' => $keep,
            'kind' => 'suggestion',
            'changeId' => 'keep',
            'body' => 'keep this',
        ])->assertSucceeded();
        $this->bob()->createDocThread(self::PATH, [
            'id' => $orphan,
            'kind' => 'suggestion',
            'changeId' => 'gone',
            'body' => 'orphan',
        ])->assertSucceeded();

        $repo = $this->app->make(DocsThreadRepository::class);
        $repo->archiveOrphanSuggestions(
            ['username' => 'bob', 'role' => 'user'],
            self::PATH,
            ['keep'],
        );

        $this->assertTrue(CalendarObject::query()->where('uid', $orphan)->exists());
        $list = $this->bob()->docThreads(self::PATH)->json('list');
        $this->assertCount(2, $list);
        $byChangeId = [];
        foreach ($list as $thread) {
            $byChangeId[$thread['changeId']] = $thread;
        }
        $this->assertFalse($byChangeId['keep']['archived']);
        $this->assertTrue($byChangeId['gone']['archived']);
        $this->assertSame($keep, $byChangeId['keep']['id']);
        $this->assertSame($orphan, $byChangeId['gone']['id']);
    }

    public function test_commenter_resolves_own_thread(): void
    {
        $this->shareCommentAndEdit();
        $rootId = $this->ulid('AN');
        $this->alice()->createDocThread(self::PATH, [
            'id' => $rootId,
            'kind' => 'comment',
            'body' => 'mine',
            'anchorText' => 'Plan',
        ])->assertSucceeded();

        $this->alice()->patchDocThread(self::PATH, $rootId, [
            'resolved' => true,
        ])->assertJsonPath('resolved', true);
    }

    public function test_commenter_cannot_resolve_someone_elses_thread(): void
    {
        $this->shareCommentAndEdit();
        $rootId = $this->ulid('AP');
        $this->bob()->createDocThread(self::PATH, [
            'id' => $rootId,
            'kind' => 'suggestion',
            'changeId' => 'bob-change',
            'body' => 'bob wrote this',
            'anchorText' => 'Plan',
        ])->assertSucceeded();

        $this->alice()->patchDocThread(self::PATH, $rootId, [
            'resolved' => true,
        ])->assertSetError('forbidden');
        $this->alice()->patchDocThread(self::PATH, $rootId, [
            'archived' => true,
        ])->assertSetError('forbidden');
        $this->alice()->patchDocThread(self::PATH, $rootId, [
            'anchorText' => 'hijacked',
            'anchorFrom' => 1,
            'anchorTo' => 2,
        ])->assertSetError('forbidden');

        $thread = $this->bob()->docThreads(self::PATH)->json('list.0');
        $this->assertFalse($thread['resolved']);
        $this->assertFalse($thread['archived']);
        $this->assertSame('Plan', $thread['anchorText']);
    }

    public function test_editor_resolves_someone_elses_thread(): void
    {
        $this->shareCommentAndEdit();
        $rootId = $this->ulid('AQ');
        $this->alice()->createDocThread(self::PATH, [
            'id' => $rootId,
            'kind' => 'comment',
            'body' => 'from alice',
            'anchorText' => 'Plan',
        ])->assertSucceeded();

        $this->carol()->patchDocThread(self::PATH, $rootId, [
            'resolved' => true,
        ])->assertJsonPath('resolved', true);
    }

    public function test_owner_resolves_someone_elses_thread(): void
    {
        $this->shareCommentAndEdit();
        $rootId = $this->ulid('AT');
        $this->alice()->createDocThread(self::PATH, [
            'id' => $rootId,
            'kind' => 'comment',
            'body' => 'from alice',
            'anchorText' => 'Plan',
        ])->assertSucceeded();

        $this->bob()->patchDocThread(self::PATH, $rootId, [
            'resolved' => true,
        ])->assertJsonPath('resolved', true);
    }

    /**
     * Yes: a legacy review grant is an editor here. DriveShareAccess gives review
     * the same mayEditContent as edit, so a reviewer may resolve someone else's thread.
     */
    public function test_review_grant_resolves_someone_elses_thread(): void
    {
        $this->asBob()->shareJmap('POST', '/api/v1/files/shares', [
            'path' => self::PATH,
            'kind' => 'member',
            'defaultAccess' => 'view',
            'shareWith' => [
                'alice' => ['access' => 'comment'],
                'carol' => ['access' => 'review'],
            ],
        ])->assertCreated();
        $rootId = $this->ulid('AW');
        $this->alice()->createDocThread(self::PATH, [
            'id' => $rootId,
            'kind' => 'comment',
            'body' => 'from alice',
            'anchorText' => 'Plan',
        ])->assertSucceeded();

        $this->carol()->patchDocThread(self::PATH, $rootId, [
            'resolved' => true,
        ])->assertJsonPath('resolved', true);
    }

    public function test_author_match_ignores_username_case_and_space(): void
    {
        $this->shareCommentAndEdit();
        $rootId = $this->ulid('AV');
        $this->alice()->createDocThread(self::PATH, [
            'id' => $rootId,
            'kind' => 'comment',
            'body' => 'from alice',
            'anchorText' => 'Plan',
        ])->assertSucceeded();

        $repo = $this->app->make(DocsThreadRepository::class);
        $patched = $repo->patch(
            ['username' => ' Alice ', 'role' => 'user'],
            self::PATH,
            $rootId,
            ['resolved' => true],
        );

        $this->assertTrue($patched['resolved']);
    }

    public function test_editor_archive_orphan_suggestions_keeps_working(): void
    {
        $this->shareCommentAndEdit();
        $keep = $this->ulid('AR');
        $orphan = $this->ulid('AS');
        $this->alice()->createDocThread(self::PATH, [
            'id' => $keep,
            'kind' => 'suggestion',
            'changeId' => 'keep',
            'body' => 'keep this',
        ])->assertSucceeded();
        $this->alice()->createDocThread(self::PATH, [
            'id' => $orphan,
            'kind' => 'suggestion',
            'changeId' => 'gone',
            'body' => 'orphan',
        ])->assertSucceeded();

        $repo = $this->app->make(DocsThreadRepository::class);
        $repo->archiveOrphanSuggestions(
            ['username' => 'carol', 'role' => 'user'],
            self::PATH,
            ['keep'],
        );

        $list = $this->bob()->docThreads(self::PATH)->json('list');
        $byChangeId = [];
        foreach ($list as $thread) {
            $byChangeId[$thread['changeId']] = $thread;
        }
        $this->assertFalse($byChangeId['keep']['archived']);
        $this->assertTrue($byChangeId['gone']['archived']);
    }

    private function shareCommentAndEdit(): void
    {
        $this->asBob()->shareJmap('POST', '/api/v1/files/shares', [
            'path' => self::PATH,
            'kind' => 'member',
            'defaultAccess' => 'view',
            'shareWith' => [
                'alice' => ['access' => 'comment'],
                'carol' => ['access' => 'edit'],
            ],
        ])->assertCreated();
    }

    private function ulid(string $suffix): string
    {
        return self::ULID_PREFIX.strtoupper($suffix);
    }

    private function asBob(): static
    {
        return $this->withBearer($this->userBearerToken());
    }

    private function bob(): ThreadsJmapClient
    {
        return $this->threadsAs('bob', $this->userBearerToken());
    }

    private function alice(): ThreadsJmapClient
    {
        return $this->threadsAs('alice', $this->adminBearerToken());
    }

    private function carol(): ThreadsJmapClient
    {
        return $this->threadsAs('carol', $this->carolBearerToken());
    }
}
