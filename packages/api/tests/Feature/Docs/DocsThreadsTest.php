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
use Tests\Support\WgwDatabaseTestCase;

#[Group('MySQLParity')]
final class DocsThreadsTest extends WgwDatabaseTestCase
{
    use DocsTestFixtures;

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
        $created = $this->asBob()->postJson($this->threadsPath(), [
            'id' => $rootId,
            'kind' => 'comment',
            'body' => 'please clarify',
            'anchorText' => 'Plan',
            'anchorFrom' => 0,
            'anchorTo' => 4,
            'anchorOccurrence' => 0,
        ])->assertCreated()->json();

        $this->assertSame($rootId, $created['id']);
        $this->assertSame('comment', $created['kind']);
        $this->assertSame(self::PATH, $created['path']);
        $this->assertSame('bob', $created['createdBy']['id']);
        $this->assertSame('please clarify', $created['messages'][0]['body']);
        $this->assertFalse($created['resolved']);
        $this->assertFalse($created['archived']);

        $replyId = $this->ulid('AB');
        $this->asBob()->postJson($this->threadUrl($rootId.'/replies'), [
            'id' => $replyId,
            'body' => 'working on it',
        ])->assertOk();

        $list = $this->asBob()->getJson($this->threadsPath())->assertOk()->json('list');
        $this->assertCount(1, $list);
        $this->assertCount(2, $list[0]['messages']);
        $this->assertSame($replyId, $list[0]['messages'][1]['id']);
        $this->assertSame('working on it', $list[0]['messages'][1]['body']);

        $this->assertGreaterThan(0, CalendarObject::query()->where('uid', $rootId)->count());
        $reloaded = $this->asBob()->getJson($this->threadsPath())->assertOk()->json('list');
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
        $this->asAlice()->postJson($this->threadsPath(), [
            'id' => $rootId,
            'kind' => 'comment',
            'body' => 'from comment grant',
            'anchorText' => 'Plan',
        ])->assertCreated();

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

        $this->asCarol()->postJson($this->threadsPath(), [
            'id' => $this->ulid('AD'),
            'kind' => 'comment',
            'body' => 'should fail',
            'anchorText' => 'Plan',
        ])->assertForbidden();

        $this->asCarol()->getJson($this->threadsPath())->assertOk()
            ->assertJsonPath('list.0.id', $rootId);
    }

    public function test_suggestion_posted_event_and_archive_stays_in_list(): void
    {
        $rootId = $this->ulid('AE');
        $this->asBob()->postJson($this->threadsPath(), [
            'id' => $rootId,
            'kind' => 'suggestion',
            'changeId' => 'change-1',
            'body' => 'why this edit?',
        ])->assertCreated();

        // Owner is the actor — no self-notify for root suggestion.
        $this->assertSame(0, Notification::query()
            ->where('action', DocsThreadActivityNotify::ACTION)
            ->count());

        $this->asBob()->patchJson($this->threadUrl($rootId), [
            'archived' => true,
            'changeId' => 'change-1',
            'anchorText' => 'Insert hello',
            'anchorFrom' => 4,
            'anchorTo' => 9,
        ])->assertOk()->assertJsonPath('archived', true)
            ->assertJsonPath('anchorText', 'Insert hello')
            ->assertJsonPath('anchorFrom', 4)
            ->assertJsonPath('anchorTo', 9);

        $this->assertTrue(CalendarObject::query()->where('uid', $rootId)->exists());
        $list = $this->asBob()->getJson($this->threadsPath())->assertOk()->json('list');
        $this->assertCount(1, $list);
        $this->assertSame($rootId, $list[0]['id']);
        $this->assertTrue($list[0]['archived']);
        $this->assertSame('why this edit?', $list[0]['messages'][0]['body']);
    }

    public function test_idempotent_create_and_changes_feed(): void
    {
        $rootId = $this->ulid('AF');
        $this->asBob()->postJson($this->threadsPath(), [
            'id' => $rootId,
            'kind' => 'comment',
            'body' => 'first',
            'anchorText' => 'Plan',
        ])->assertCreated();
        $this->asBob()->postJson($this->threadsPath(), [
            'id' => $rootId,
            'kind' => 'comment',
            'body' => 'retry must not win',
            'anchorText' => 'Plan',
        ])->assertCreated()->assertJsonPath('messages.0.body', 'first');

        $changes = $this->asBob()->getJson($this->threadUrl('changes'))->assertOk()->json();
        $this->assertContains($rootId, $changes['created']);
        $this->assertNotSame('', $changes['newState']);
    }

    public function test_changes_walk_lists_a_new_thread_after_a_repeated_uri_in_the_first_page(): void
    {
        $oldId = $this->ulid('AH');
        $this->asBob()->postJson($this->threadsPath(), [
            'id' => $oldId,
            'kind' => 'comment',
            'body' => 'old',
            'anchorText' => 'Plan',
        ])->assertCreated();
        $since = (string) $this->asBob()->getJson($this->threadUrl('changes'))->assertOk()->json('newState');

        // More than one page of change rows, all on the same thread: Sabre dedupes by uri and would
        // report no more changes with a token just past the page.
        for ($i = 0; $i < DocsThreadRepository::CHANGES_PAGE_SIZE + 5; $i++) {
            $this->asBob()->postJson($this->threadUrl($oldId.'/reactions'), ['emoji' => '👍'])->assertOk();
        }
        $newId = $this->ulid('AJ');
        $this->asBob()->postJson($this->threadsPath(), [
            'id' => $newId,
            'kind' => 'comment',
            'body' => 'new',
            'anchorText' => 'Plan',
        ])->assertCreated();

        $seen = [];
        $pages = 0;
        do {
            $page = $this->asBob()->getJson($this->threadUrl('changes').'&since='.urlencode($since))->assertOk()->json();
            $seen = array_merge($seen, $page['created'], $page['updated']);
            $since = (string) $page['newState'];
            $pages++;
        } while (($page['hasMoreChanges'] ?? false) === true && $pages < 20);

        $this->assertGreaterThan(1, $pages);
        $this->assertContains($newId, $seen);
    }

    public function test_reactions_and_resolve(): void
    {
        $rootId = $this->ulid('AG');
        $this->asBob()->postJson($this->threadsPath(), [
            'id' => $rootId,
            'kind' => 'comment',
            'body' => 'root',
            'anchorText' => 'Plan',
        ])->assertCreated();

        $this->asBob()->postJson($this->threadUrl($rootId.'/reactions'), [
            'emoji' => '👍',
        ])->assertOk()->assertJsonPath('reactions.0.emoji', '👍')
            ->assertJsonPath('reactions.0.userIds.0', 'bob');

        $this->asBob()->patchJson($this->threadUrl($rootId), [
            'resolved' => true,
        ])->assertOk()->assertJsonPath('resolved', true);
    }

    public function test_suggestion_root_can_be_created_with_empty_body(): void
    {
        $rootId = $this->ulid('AK');
        $this->asBob()->postJson($this->threadsPath(), [
            'id' => $rootId,
            'kind' => 'suggestion',
            'changeId' => 'change-empty',
            'body' => '',
            'anchorText' => 'Replace draft',
        ])->assertCreated()
            ->assertJsonPath('id', $rootId)
            ->assertJsonPath('archived', false)
            ->assertJsonPath('anchorText', 'Replace draft')
            ->assertJsonPath('messages.0.body', '');
    }

    public function test_comment_root_with_empty_body_fails(): void
    {
        $this->asBob()->postJson($this->threadsPath(), [
            'id' => $this->ulid('AM'),
            'kind' => 'comment',
            'body' => '',
            'anchorText' => 'Plan',
        ])->assertStatus(400)
            ->assertJsonPath('error', 'body is required.')
            ->assertJsonPath('code', 'bad_request');
    }

    public function test_orphan_suggestions_are_archived_not_deleted(): void
    {
        $keep = $this->ulid('AH');
        $orphan = $this->ulid('AJ');
        $this->asBob()->postJson($this->threadsPath(), [
            'id' => $keep,
            'kind' => 'suggestion',
            'changeId' => 'keep',
            'body' => 'keep this',
        ])->assertCreated();
        $this->asBob()->postJson($this->threadsPath(), [
            'id' => $orphan,
            'kind' => 'suggestion',
            'changeId' => 'gone',
            'body' => 'orphan',
        ])->assertCreated();

        $repo = $this->app->make(DocsThreadRepository::class);
        $repo->archiveOrphanSuggestions(
            ['username' => 'bob', 'role' => 'user'],
            self::PATH,
            ['keep'],
        );

        $this->assertTrue(CalendarObject::query()->where('uid', $orphan)->exists());
        $list = $this->asBob()->getJson($this->threadsPath())->assertOk()->json('list');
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
        $this->asAlice()->postJson($this->threadsPath(), [
            'id' => $rootId,
            'kind' => 'comment',
            'body' => 'mine',
            'anchorText' => 'Plan',
        ])->assertCreated();

        $this->asAlice()->patchJson($this->threadUrl($rootId), [
            'resolved' => true,
        ])->assertOk()->assertJsonPath('resolved', true);
    }

    public function test_commenter_cannot_resolve_someone_elses_thread(): void
    {
        $this->shareCommentAndEdit();
        $rootId = $this->ulid('AP');
        $this->asBob()->postJson($this->threadsPath(), [
            'id' => $rootId,
            'kind' => 'suggestion',
            'changeId' => 'bob-change',
            'body' => 'bob wrote this',
            'anchorText' => 'Plan',
        ])->assertCreated();

        $this->asAlice()->patchJson($this->threadUrl($rootId), [
            'resolved' => true,
        ])->assertForbidden()->assertJsonPath('code', 'forbidden');
        $this->asAlice()->patchJson($this->threadUrl($rootId), [
            'archived' => true,
        ])->assertForbidden()->assertJsonPath('code', 'forbidden');
        $this->asAlice()->patchJson($this->threadUrl($rootId), [
            'anchorText' => 'hijacked',
            'anchorFrom' => 1,
            'anchorTo' => 2,
        ])->assertForbidden()->assertJsonPath('code', 'forbidden');

        $thread = $this->asBob()->getJson($this->threadsPath())->assertOk()->json('list.0');
        $this->assertFalse($thread['resolved']);
        $this->assertFalse($thread['archived']);
        $this->assertSame('Plan', $thread['anchorText']);
    }

    public function test_editor_resolves_someone_elses_thread(): void
    {
        $this->shareCommentAndEdit();
        $rootId = $this->ulid('AQ');
        $this->asAlice()->postJson($this->threadsPath(), [
            'id' => $rootId,
            'kind' => 'comment',
            'body' => 'from alice',
            'anchorText' => 'Plan',
        ])->assertCreated();

        $this->asCarol()->patchJson($this->threadUrl($rootId), [
            'resolved' => true,
        ])->assertOk()->assertJsonPath('resolved', true);
    }

    public function test_owner_resolves_someone_elses_thread(): void
    {
        $this->shareCommentAndEdit();
        $rootId = $this->ulid('AT');
        $this->asAlice()->postJson($this->threadsPath(), [
            'id' => $rootId,
            'kind' => 'comment',
            'body' => 'from alice',
            'anchorText' => 'Plan',
        ])->assertCreated();

        $this->asBob()->patchJson($this->threadUrl($rootId), [
            'resolved' => true,
        ])->assertOk()->assertJsonPath('resolved', true);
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
        $this->asAlice()->postJson($this->threadsPath(), [
            'id' => $rootId,
            'kind' => 'comment',
            'body' => 'from alice',
            'anchorText' => 'Plan',
        ])->assertCreated();

        $this->asCarol()->patchJson($this->threadUrl($rootId), [
            'resolved' => true,
        ])->assertOk()->assertJsonPath('resolved', true);
    }

    public function test_author_match_ignores_username_case_and_space(): void
    {
        $this->shareCommentAndEdit();
        $rootId = $this->ulid('AV');
        $this->asAlice()->postJson($this->threadsPath(), [
            'id' => $rootId,
            'kind' => 'comment',
            'body' => 'from alice',
            'anchorText' => 'Plan',
        ])->assertCreated();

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
        $this->asAlice()->postJson($this->threadsPath(), [
            'id' => $keep,
            'kind' => 'suggestion',
            'changeId' => 'keep',
            'body' => 'keep this',
        ])->assertCreated();
        $this->asAlice()->postJson($this->threadsPath(), [
            'id' => $orphan,
            'kind' => 'suggestion',
            'changeId' => 'gone',
            'body' => 'orphan',
        ])->assertCreated();

        $repo = $this->app->make(DocsThreadRepository::class);
        $repo->archiveOrphanSuggestions(
            ['username' => 'carol', 'role' => 'user'],
            self::PATH,
            ['keep'],
        );

        $list = $this->asBob()->getJson($this->threadsPath())->assertOk()->json('list');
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

    private function threadsPath(): string
    {
        return $this->threadUrl(null);
    }

    private function threadUrl(?string $suffix): string
    {
        $base = '/api/v1/files/threads'.($suffix !== null && $suffix !== '' ? '/'.$suffix : '');

        return $base.'?path='.urlencode(self::PATH);
    }

    private function ulid(string $suffix): string
    {
        return self::ULID_PREFIX.strtoupper($suffix);
    }

    private function asBob()
    {
        return $this->withBearer($this->userBearerToken());
    }

    private function asAlice()
    {
        return $this->withBearer($this->adminBearerToken());
    }

    private function asCarol()
    {
        return $this->withBearer($this->carolBearerToken());
    }
}
