<?php

declare(strict_types=1);

namespace Tests\Feature\Notify;

use App\Models\Notification;
use PHPUnit\Framework\Attributes\Group;
use Tests\Support\DocsTestFixtures;
use Tests\Support\Tasks\TasksJmapResult;
use Tests\Support\Threads\ThreadsJmapClient;
use Tests\Support\Threads\ThreadsOverJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * `docs.mentioned` and `sheets.mentioned` (#2591): a mention in a comment on a
 * Drive file reaches only people who may read that file.
 * bob owns the file, alice may comment, carol has no access.
 */
#[Group('MySQLParity')]
final class ThreadMentionedNotifyTest extends WgwDatabaseTestCase
{
    use DocsTestFixtures;
    use ThreadsOverJmap;

    private const ULID_PREFIX = '01J6Y6M0R2V9GKJ4W1T8Q3ZB';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDocsFixtures();
        $this->seedDocFile('bob', 'plan.md', "# Plan\n\nInitial");
        $this->seedDocFile('bob', 'budget.ycsv', "a,b\n1,2");
        $this->seedSharedTeamForEveryone();
        foreach (['plan.md', 'budget.ycsv'] as $name) {
            $this->withBearer($this->userBearerToken())->shareJmap('POST', '/api/v1/files/shares', [
                'path' => '/users/bob/docs/'.$name,
                'kind' => 'member',
                'defaultAccess' => 'view',
                'shareWith' => ['alice' => ['access' => 'comment']],
            ])->assertCreated();
        }
    }

    protected function tearDown(): void
    {
        $this->tearDownDocsFixtures();
        parent::tearDown();
    }

    public function test_mentioned_reader_gets_a_mention_row_instead_of_the_general_one(): void
    {
        $this->comment('plan.md', 'AA', 'bob', 'hey @alice please look')->assertSucceeded();

        $row = $this->mentionRows('alice')->first();
        $this->assertNotNull($row);
        $this->assertSame('docs', $row->domain);
        $this->assertSame('mentioned', $row->action);
        $this->assertStringStartsWith('/docs?id=fn-', $row->navigate);
        $item = $this->inbox('alice')[0];
        $this->assertSame('Bob mentioned you on plan.md', $item['title']);
        $this->assertStringContainsString('please look', (string) $item['body']);
        $this->assertSame(1, $this->mentionRows('alice')->count());
        $this->assertSame(0, Notification::query()->where('principal', 'alice')->where('action', 'thread_activity')->count());
        $this->assertSame(0, Notification::query()->where('principal', 'bob')->count());
    }

    public function test_a_spreadsheet_mention_is_a_sheets_mention(): void
    {
        $this->comment('budget.ycsv', 'AB', 'bob', 'check @alice')->assertSucceeded();

        $row = $this->mentionRows('alice')->firstOrFail();
        $this->assertSame('sheets', $row->domain);
        $this->assertSame('mentioned', $row->action);
        $this->assertStringStartsWith('/sheets?id=fn-', $row->navigate);
        $this->assertSame('Bob mentioned you on budget.ycsv', $this->inbox('alice')[0]['title']);
    }

    public function test_someone_who_cannot_read_the_file_gets_nothing_at_all(): void
    {
        $this->comment('plan.md', 'AC', 'bob', 'secret plan, @carol')->assertSucceeded();

        $this->assertSame(0, Notification::query()->where('principal', 'carol')->count());
    }

    public function test_another_comment_in_the_same_thread_updates_the_same_row(): void
    {
        $this->comment('plan.md', 'AD', 'bob', 'ping @alice')->assertSucceeded();
        $this->threads('bob')->replyDocThread('/users/bob/docs/plan.md', self::ULID_PREFIX.'AD', [
            'id' => self::ULID_PREFIX.'AE',
            'body' => 'again @alice',
        ])->assertSucceeded();

        $rows = $this->mentionRows('alice')->get();
        $this->assertCount(1, $rows);
        $this->assertNull($rows[0]->read_at);
        $this->assertStringContainsString('again', (string) $this->inbox('alice')[0]['body']);
    }

    public function test_the_actor_is_never_told_about_their_own_mention(): void
    {
        $this->comment('plan.md', 'AF', 'bob', 'note to self @bob')->assertSucceeded();

        $this->assertSame(0, Notification::query()->where('principal', 'bob')->count());
    }

    /**
     * @return list<array<string, mixed>>
     */
    private function inbox(string $username): array
    {
        $this->app->forgetScopedInstances();

        return $this->asUser($username)->getJson('/api/v1/notifications')->assertOk()->json('list');
    }

    private function mentionRows(string $principal)
    {
        return Notification::query()->where('principal', $principal)->whereIn('domain', ['docs', 'sheets'])->where('action', 'mentioned');
    }

    private function comment(string $file, string $suffix, string $as, string $body): TasksJmapResult
    {
        return $this->threads($as)->createDocThread('/users/bob/docs/'.$file, [
            'id' => self::ULID_PREFIX.$suffix,
            'kind' => 'comment',
            'body' => $body,
            'anchorText' => 'Plan',
        ]);
    }

    private function threads(string $username): ThreadsJmapClient
    {
        return $this->threadsAs($username, match ($username) {
            'alice' => $this->adminBearerToken(),
            'carol' => $this->carolBearerToken(),
            default => $this->userBearerToken(),
        });
    }

    private function asUser(string $username)
    {
        return $this->withBearer(match ($username) {
            'alice' => $this->adminBearerToken(),
            'carol' => $this->carolBearerToken(),
            default => $this->userBearerToken(),
        });
    }
}
