<?php

declare(strict_types=1);

namespace Tests\Feature\Notify;

use App\Models\CalendarObject;
use App\Models\DriveShareGrant;
use App\Models\JmapFileNode;
use App\Models\Notification;
use App\Models\Principal;
use App\Services\Drive\DriveService;
use App\Services\Notify\VapidPushService;
use Illuminate\Support\Facades\DB;
use PHPUnit\Framework\Attributes\Group;
use Tests\Support\DocsTestFixtures;
use Tests\Support\Threads\ThreadsJmapClient;
use Tests\Support\Threads\ThreadsOverJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Docs and Sheets rows point at the file and its comment (#3034, chunk B2):
 * the bell and the push read the file's name and path and the comment's text
 * when shown, as the reader may see them now. bob owns the files, alice may
 * comment on them.
 */
#[Group('MySQLParity')]
final class DocsNotificationReferencesTest extends WgwDatabaseTestCase
{
    use DocsTestFixtures;
    use ThreadsOverJmap;

    private const SENTINEL = 'Sentinel-b2c9';

    private const ULID_PREFIX = '01J6Y6M0R2V9GKJ4W1T8Q3ZD';

    private const PATH = '/users/bob/docs/plan.md';

    private const SHEET = '/users/bob/docs/budget.ycsv';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDocsFixtures();
        // Written to disk only: the file index has not seen either file yet.
        $this->seedDocFile('bob', 'plan.md', "# Plan\n\nInitial");
        $this->seedDocFile('bob', 'budget.ycsv', "a,b\n1,2");
        $this->seedSharedTeamForEveryone();
    }

    protected function tearDown(): void
    {
        $this->tearDownDocsFixtures();
        parent::tearDown();
    }

    public function test_docs_rows_hold_no_file_name_path_comment_or_names(): void
    {
        // Concatenated in PHP: `||` is OR on MySQL.
        foreach (Principal::query()->whereIn('uri', ['principals/bob', 'principals/alice'])->get() as $principal) {
            $principal->update(['displayname' => $principal->displayname.' '.self::SENTINEL]);
        }
        $this->seedDocFile('bob', self::SENTINEL.'.md', '# Secret');
        $path = '/users/bob/docs/'.self::SENTINEL.'.md';
        $this->share($path);
        $this->share(self::SHEET);
        $this->comment($path, 'AA', 'alice', 'note '.self::SENTINEL);
        $this->comment($path, 'AB', 'bob', 'hey @alice '.self::SENTINEL);
        $this->comment(self::SHEET, 'AC', 'bob', 'sum @alice '.self::SENTINEL);

        $rows = Notification::query()->get();
        $this->assertEqualsCanonicalizing(
            ['docs.shared', 'docs.shared', 'docs.thread_activity', 'docs.mentioned', 'sheets.mentioned'],
            $rows->map(static fn (Notification $row): string => $row->domain.'.'.$row->action)->all(),
        );
        foreach ($rows as $row) {
            $raw = json_encode(DB::table('notifications')->where('id', $row->id)->first(), JSON_THROW_ON_ERROR);
            $label = $row->domain.'.'.$row->action;
            $this->assertStringNotContainsString(strtolower(self::SENTINEL), strtolower($raw), $label);
            $this->assertStringNotContainsString('budget', $raw, $label);
            $this->assertStringNotContainsString('users/bob', $raw, $label);
            $this->assertNull($row->body, $label);
            $this->assertIsArray($row->data);
            foreach (['actor', 'path', 'fileName', 'snippet', 'summary'] as $text) {
                $this->assertArrayNotHasKey($text, $row->data, $label);
            }
            $this->assertMatchesRegularExpression('/^fn-[0-9a-f]{32}$/', (string) ($row->data['nodeId'] ?? ''), $label);
            $this->assertStringNotContainsString('file=', (string) $row->navigate, $label);
        }
        $mention = $this->row('alice', 'sheets', 'mentioned');
        $this->assertSame('You were mentioned in a spreadsheet', $mention->title);
        $this->assertSame('bob', $mention->data['actorUsername'] ?? null);
        $this->assertSame(self::ULID_PREFIX.'AC', $mention->data['subjectId'] ?? null);
        $this->assertSame(self::ULID_PREFIX.'AC', $mention->data['messageId'] ?? null);
        $this->assertSame('/sheets?id='.$mention->data['nodeId'], $mention->navigate);
    }

    public function test_a_doc_the_index_had_not_seen_shows_the_same_text_as_before(): void
    {
        $this->assertNull(JmapFileNode::query()->where('storage_key', ltrim(self::PATH, '/'))->first());
        $this->share(self::PATH);
        $this->comment(self::PATH, 'BA', 'alice', 'please clarify');

        $node = JmapFileNode::query()->where('storage_key', ltrim(self::PATH, '/'))->whereNull('deleted_at')->firstOrFail();
        $comment = $this->inboxItem('bob', 'docs', 'thread_activity');
        $this->assertSame('Alice left a comment on plan.md', $comment['title']);
        $this->assertSame('please clarify', $comment['body']);
        $this->assertSame('Alice', $comment['data']['actor']);
        $this->assertSame('alice', $comment['data']['actorUsername']);
        $this->assertSame('plan.md', $comment['data']['fileName']);
        $this->assertSame(self::PATH, $comment['data']['path']);
        $this->assertSame('please clarify', $comment['data']['snippet']);
        $this->assertSame('/docs?id='.$node->node_id, $comment['navigate']);

        $shared = $this->inboxItem('alice', 'docs', 'shared');
        $this->assertSame('Bob shared plan.md with you', $shared['title']);
        $this->assertSame(self::PATH, $shared['body']);
        $this->assertSame('Bob', $shared['data']['actor']);
        $this->assertSame(self::PATH, $shared['data']['path']);
        $this->assertSame('plan.md', $shared['data']['fileName']);
        $this->assertSame('/docs', $shared['navigate']);
    }

    public function test_a_shared_folder_gets_a_node_too(): void
    {
        $this->share('/users/bob/docs');

        $row = $this->row('alice', 'docs', 'shared');
        $folder = JmapFileNode::query()->where('storage_key', 'users/bob/docs')->whereNull('deleted_at')->firstOrFail();
        $this->assertTrue($folder->is_dir);
        $this->assertSame($folder->node_id, $row->data['nodeId'] ?? null);
        $this->assertSame('Bob shared docs with you', $this->inboxItem('alice', 'docs', 'shared')['title']);
    }

    public function test_mentions_in_a_doc_and_a_sheet_show_the_same_text_as_before(): void
    {
        $this->share(self::PATH);
        $this->share(self::SHEET);
        $this->comment(self::PATH, 'CA', 'bob', 'hey @alice please look');
        $this->comment(self::SHEET, 'CB', 'bob', 'check @alice');

        $doc = $this->inboxItem('alice', 'docs', 'mentioned');
        $this->assertSame('Bob mentioned you on plan.md', $doc['title']);
        $this->assertSame('hey @alice please look', $doc['body']);
        $this->assertSame('plan.md', $doc['data']['summary']);
        $this->assertSame(self::PATH, $doc['data']['path']);
        $sheet = $this->inboxItem('alice', 'sheets', 'mentioned');
        $this->assertSame('Bob mentioned you on budget.ycsv', $sheet['title']);
        $this->assertSame('check @alice', $sheet['body']);
        $this->assertStringStartsWith('/sheets?id=fn-', $sheet['navigate']);
    }

    public function test_a_newer_mention_in_the_thread_shows_the_newer_comment(): void
    {
        $this->share(self::PATH);
        $this->comment(self::PATH, 'CC', 'bob', 'ping @alice');
        $this->threads('bob')->replyDocThread(self::PATH, self::ULID_PREFIX.'CC', [
            'id' => self::ULID_PREFIX.'CD',
            'body' => 'again @alice',
        ])->assertSucceeded();

        $this->assertSame(self::ULID_PREFIX.'CD', $this->row('alice', 'docs', 'mentioned')->data['messageId'] ?? null);
        $this->assertSame('again @alice', $this->inboxItem('alice', 'docs', 'mentioned')['body']);
    }

    public function test_push_shows_the_same_text_as_before(): void
    {
        $this->share(self::PATH);
        $this->comment(self::PATH, 'DA', 'alice', 'please clarify');
        $this->comment(self::PATH, 'DB', 'bob', 'hey @alice please look');

        $this->app->forgetScopedInstances();
        $push = app(VapidPushService::class)->pushPayload($this->row('bob', 'docs', 'thread_activity'));
        $this->assertSame('Alice left a comment on plan.md', $push['title']);
        $this->assertSame('please clarify', $push['body']);
        $this->app->forgetScopedInstances();
        $push = app(VapidPushService::class)->pushPayload($this->row('alice', 'docs', 'shared'));
        $this->assertSame('Bob shared plan.md with you', $push['title']);
        $this->assertSame(self::PATH, $push['body']);
        $this->app->forgetScopedInstances();
        $push = app(VapidPushService::class)->pushPayload($this->row('alice', 'docs', 'mentioned'));
        $this->assertSame('Bob mentioned you on plan.md', $push['title']);
        $this->assertSame('hey @alice please look', $push['body']);
    }

    public function test_a_renamed_doc_shows_its_new_name_and_path(): void
    {
        $this->share(self::PATH);
        $this->comment(self::PATH, 'EA', 'alice', 'please clarify');

        app(DriveService::class)->renameItem(['username' => 'bob', 'role' => 'user'], '/users/bob/docs', 'plan.md', 'roadmap.md');

        $comment = $this->inboxItem('bob', 'docs', 'thread_activity');
        $this->assertSame('Alice left a comment on roadmap.md', $comment['title']);
        $this->assertSame('please clarify', $comment['body']);
        $this->assertSame('/users/bob/docs/roadmap.md', $comment['data']['path']);
        $shared = $this->inboxItem('alice', 'docs', 'shared');
        $this->assertSame('Bob shared roadmap.md with you', $shared['title']);
        $this->assertSame('/users/bob/docs/roadmap.md', $shared['data']['path']);
    }

    public function test_a_deleted_doc_shows_the_neutral_line(): void
    {
        $this->share(self::PATH);
        $this->comment(self::PATH, 'FA', 'alice', 'please clarify');

        app(DriveService::class)->deleteItems(['username' => 'bob', 'role' => 'user'], [['path' => self::PATH]]);

        $comment = $this->inboxItem('bob', 'docs', 'thread_activity');
        $this->assertSame('New activity on a document', $comment['title']);
        $this->assertNull($comment['body']);
        $this->assertNull($comment['data']);
        $shared = $this->inboxItem('alice', 'docs', 'shared');
        $this->assertSame('A document was shared with you', $shared['title']);
        $this->assertNull($shared['data']);
    }

    public function test_a_reader_whose_share_was_revoked_sees_the_neutral_line(): void
    {
        $shareId = $this->share(self::PATH);
        $this->comment(self::PATH, 'GA', 'bob', 'hey @alice please look');
        // Ended under the sweep's feet: the rows stay, and the bell reads them as alice may now.
        $this->assertSame(1, DriveShareGrant::query()->where('share_id', $shareId)->update(['status' => 'revoked']));

        $mention = $this->inboxItem('alice', 'docs', 'mentioned');
        $this->assertSame('You were mentioned in a document', $mention['title']);
        $this->assertNull($mention['body']);
        $this->assertNull($mention['data']);
        $shared = $this->inboxItem('alice', 'docs', 'shared');
        $this->assertSame('A document was shared with you', $shared['title']);
        $this->assertNull($shared['data']);
    }

    public function test_a_deleted_comment_shows_the_neutral_line(): void
    {
        $this->share(self::PATH);
        $this->comment(self::PATH, 'HA', 'alice', 'please clarify');
        CalendarObject::query()->where('uid', self::ULID_PREFIX.'HA')->delete();

        $comment = $this->inboxItem('bob', 'docs', 'thread_activity');
        $this->assertSame('New activity on a document', $comment['title']);
        $this->assertNull($comment['body']);
        $this->assertNull($comment['data']);
    }

    public function test_a_row_written_before_references_still_shows_its_stored_text(): void
    {
        $this->share(self::PATH);
        $row = $this->row('alice', 'docs', 'shared');
        $row->update(['data' => [
            'actor' => 'Bob', 'path' => '/users/bob/docs/old.md', 'fileName' => 'old.md', 'nodeId' => $row->data['nodeId'] ?? null,
        ]]);

        $shared = $this->inboxItem('alice', 'docs', 'shared');
        $this->assertSame('Bob shared old.md with you', $shared['title']);
        $this->assertSame('/users/bob/docs/old.md', $shared['data']['path']);
    }

    public function test_an_inbox_about_many_docs_resolves_in_few_queries(): void
    {
        for ($n = 0; $n < 8; $n++) {
            $this->seedDocFile('bob', "doc-{$n}.md", "# Doc {$n}");
            $this->share("/users/bob/docs/doc-{$n}.md");
            $this->comment("/users/bob/docs/doc-{$n}.md", 'J'.$n, 'bob', "look @alice {$n}");
        }
        $token = $this->issueBearerTokenFor('alice');
        $this->withBearer($token)->getJson('/api/v1/notifications')->assertOk();
        $this->app->forgetScopedInstances();

        DB::connection('wgw')->enableQueryLog();
        DB::enableQueryLog();
        $list = $this->withBearer($token)->getJson('/api/v1/notifications')->assertOk()->json('list');
        $queries = count(DB::connection('wgw')->getQueryLog()) + count(DB::getQueryLog());

        $this->assertCount(16, $list);
        $this->assertSame('Bob mentioned you on doc-7.md', $list[0]['title']);
        $this->assertLessThanOrEqual(25, $queries);
    }

    private function share(string $path): string
    {
        return (string) $this->asUser('bob')->shareJmap('POST', '/api/v1/files/shares', [
            'path' => $path,
            'kind' => 'member',
            'defaultAccess' => 'view',
            'shareWith' => ['alice' => ['access' => 'comment']],
        ])->assertCreated()->json('data.id');
    }

    private function comment(string $path, string $suffix, string $as, string $body): void
    {
        $this->threads($as)->createDocThread($path, [
            'id' => self::ULID_PREFIX.$suffix,
            'kind' => 'comment',
            'body' => $body,
            'anchorText' => 'Plan',
        ])->assertSucceeded();
    }

    private function threads(string $username): ThreadsJmapClient
    {
        return $this->threadsAs($username, $username === 'bob' ? $this->userBearerToken() : null);
    }

    private function row(string $principal, string $domain, string $action): Notification
    {
        $row = Notification::query()->where('principal', $principal)->where('domain', $domain)->where('action', $action)->first();
        $this->assertNotNull($row);

        return $row;
    }

    /**
     * @return array<string, mixed>
     */
    private function inboxItem(string $username, string $domain, string $action): array
    {
        $this->app->forgetScopedInstances();
        foreach ((array) $this->asUser($username)->getJson('/api/v1/notifications')->assertOk()->json('list') as $item) {
            if ($item['domain'] === $domain && $item['action'] === $action) {
                return $item;
            }
        }
        $this->fail("no {$domain}.{$action} row for {$username}");
    }

    private function asUser(string $username): static
    {
        return $this->withBearer($username === 'bob' ? $this->userBearerToken() : $this->issueBearerTokenFor($username));
    }
}
