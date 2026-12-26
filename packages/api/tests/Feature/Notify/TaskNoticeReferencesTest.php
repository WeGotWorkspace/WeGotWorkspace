<?php

declare(strict_types=1);

namespace Tests\Feature\Notify;

use App\Models\Notification;
use App\Models\Principal;
use App\Services\Notify\VapidPushService;
use Illuminate\Support\Facades\DB;
use Illuminate\Testing\TestResponse;
use Tests\Support\OptimisticConcurrencyTestHelpers;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * tasks.assigned and tasks.status_changed keep references, not text (#3034,
 * chunk B4): a row stores the task id and the actor's username; the bell and
 * Web Push word it from the task as the reader can see it now.
 *
 * bob owns "Groceries", shared with alice (write) and carol (read).
 */
final class TaskNoticeReferencesTest extends WgwDatabaseTestCase
{
    use OptimisticConcurrencyTestHelpers;
    use TasksTestFixtures;

    private const SENTINEL = 'Sentinel-71aa';

    private string $listId;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTasksFixtures();
        $this->seedInboxTaskListFor('alice');
        $this->seedSharedTeam('crew', 'bob', 'alice', 'carol');
        $this->listId = (string) $this->asUser('bob')
            ->postJson('/api/v1/tasks/tasklists', ['name' => 'Groceries'])
            ->assertCreated()
            ->json('id');
        $this->asUser('bob')->patchJson('/api/v1/tasks/tasklists/'.$this->listId, ['shareWith' => [
            'alice' => ['mayWriteAll' => true],
            'carol' => ['mayWriteAll' => false],
        ]])->assertOk();
    }

    /**
     * The task's title is checked by key, not by the sentinel: a task's id
     * is a slug of its first title, and that id is the reference.
     */
    public function test_task_notice_rows_hold_no_task_title_or_names(): void
    {
        // Concatenated in PHP: `||` is OR on MySQL.
        foreach (Principal::query()->whereIn('uri', ['principals/bob', 'principals/alice'])->get() as $principal) {
            $principal->update(['displayname' => $principal->displayname.' '.self::SENTINEL]);
        }
        $taskId = $this->assignedTask('Buy milk');
        $this->complete('alice', $taskId);

        $assigned = $this->row('alice', 'assigned');
        $status = $this->row('bob', 'status_changed');
        foreach ([$assigned, $status] as $row) {
            $this->assertStringNotContainsString(
                strtolower(self::SENTINEL),
                strtolower(json_encode(DB::table('notifications')->where('id', $row->id)->first(), JSON_THROW_ON_ERROR)),
                $row->action.' row',
            );
            $this->assertNull($row->body);
            $this->assertIsArray($row->data);
            $this->assertArrayNotHasKey('actor', $row->data);
            $this->assertArrayNotHasKey('summary', $row->data);
            $this->assertSame($taskId, $row->data['taskId'] ?? null);
        }
        $this->assertSame('You were assigned a task', $assigned->title);
        $this->assertSame('bob', $assigned->data['actorUsername'] ?? null);
        $this->assertSame('Task status changed', $status->title);
        $this->assertSame('alice', $status->data['actorUsername'] ?? null);
        $this->assertSame('completed', $status->data['toStatus'] ?? null);
    }

    public function test_the_bell_and_push_show_the_same_text_as_before(): void
    {
        $taskId = $this->assignedTask('Buy milk');
        $this->complete('alice', $taskId);

        $this->assertSame('Bob assigned you Buy milk', $this->inbox('alice')[0]['title']);
        $status = $this->inbox('bob')[0];
        $this->assertSame('Alice completed Buy milk', $status['title']);
        $this->assertSame('Alice', $status['data']['actor']);
        $this->assertSame('Buy milk', $status['data']['summary']);

        $this->app->forgetScopedInstances();
        $push = app(VapidPushService::class)->pushPayload($this->row('alice', 'assigned'));
        $this->assertSame('Bob assigned you Buy milk', $push['title']);
        $this->app->forgetScopedInstances();
        $push = app(VapidPushService::class)->pushPayload($this->row('bob', 'status_changed'));
        $this->assertSame('Alice completed Buy milk', $push['title']);
    }

    public function test_a_renamed_task_shows_its_current_title(): void
    {
        $taskId = $this->assignedTask('Buy milk');
        $this->patchAs('bob', $taskId, ['title' => 'Buy oat milk'])->assertOk();

        $this->assertSame('Bob assigned you Buy oat milk', $this->inbox('alice')[0]['title']);
    }

    public function test_a_deleted_task_shows_the_neutral_line(): void
    {
        $taskId = $this->assignedTask('Buy milk');
        $url = '/api/v1/tasks/items/'.$taskId;
        $etag = (string) $this->asUser('bob')->getJson($url)->assertOk()->json('etag');
        $this->asUser('bob')->deleteJson($url, [], $this->withIfMatch($etag))->assertSuccessful();

        $item = $this->inbox('alice')[0];
        $this->assertSame('You were assigned a task', $item['title']);
        $this->assertNull($item['data']);
    }

    public function test_a_reader_whose_share_ended_sees_the_neutral_line(): void
    {
        $this->assignedTask('Buy milk');
        $this->asUser('bob')->patchJson('/api/v1/tasks/tasklists/'.$this->listId, ['shareWith' => [
            'alice' => null,
        ]])->assertOk();

        $item = $this->inbox('alice')[0];
        $this->assertSame('You were assigned a task', $item['title']);
        $this->assertNull($item['data']);
    }

    public function test_a_reader_who_dismissed_the_share_sees_the_neutral_line(): void
    {
        // Still reachable but no longer listed: the batched unlisted-list path decides.
        $this->assignedTask('Buy milk');
        $aliceListId = null;
        foreach ((array) $this->asUser('alice')->getJson('/api/v1/tasks/tasklists')->assertOk()->json('list') as $list) {
            if (($list['name'] ?? null) === 'Groceries') {
                $aliceListId = (string) $list['id'];
            }
        }
        $this->assertNotNull($aliceListId);
        $this->asUser('alice')->patchJson('/api/v1/tasks/tasklists/'.$aliceListId, ['isSubscribed' => false])->assertOk();

        $item = $this->inbox('alice')[0];
        $this->assertSame('You were assigned a task', $item['title']);
        $this->assertNull($item['data']);
    }

    public function test_a_row_written_before_references_still_shows_its_stored_text(): void
    {
        $taskId = $this->assignedTask('Buy milk');
        Notification::query()->where('principal', 'alice')->update(['data' => json_encode([
            'actor' => 'Bob', 'summary' => 'Title back then', 'taskId' => $taskId,
        ], JSON_THROW_ON_ERROR)]);

        $this->assertSame('Bob assigned you Title back then', $this->inbox('alice')[0]['title']);
    }

    public function test_an_inbox_about_many_tasks_resolves_in_few_queries(): void
    {
        // Under the pair rate limit of TaskAssignedRateLimiter (10 an hour).
        for ($n = 0; $n < 8; $n++) {
            $this->assignedTask('Task '.$n);
        }
        $token = $this->issueBearerTokenFor('alice');
        $this->withBearer($token)->getJson('/api/v1/notifications')->assertOk();
        $this->app->forgetScopedInstances();

        DB::enableQueryLog();
        $list = $this->withBearer($token)->getJson('/api/v1/notifications')->assertOk()->json('list');
        $queries = count(DB::getQueryLog());
        DB::disableQueryLog();

        $assigned = array_values(array_filter($list, static fn (array $item): bool => $item['action'] === 'assigned'));
        $this->assertCount(8, $assigned);
        $this->assertSame('Bob assigned you Task 7', $assigned[0]['title']);
        $this->assertLessThanOrEqual(25, $queries);
    }

    private function assignedTask(string $title): string
    {
        $taskId = (string) $this->asUser('bob')
            ->postJson('/api/v1/tasks/items', [...$this->sampleTaskCreatePayload($this->listId), 'title' => $title])
            ->assertCreated()
            ->json('id');
        $this->patchAs('bob', $taskId, ['participants' => [
            'u:alice' => ['@type' => 'Participant', 'roles' => ['attendee']],
        ]])->assertOk();

        return $taskId;
    }

    private function complete(string $username, string $taskId): void
    {
        $this->patchAs($username, $taskId, ['workflowStatus' => 'completed', 'progress' => 100])->assertOk();
    }

    private function row(string $principal, string $action): Notification
    {
        $row = Notification::query()->where('principal', $principal)->where('action', $action)->orderByDesc('id')->first();
        $this->assertNotNull($row);

        return $row;
    }

    /**
     * @return list<array<string, mixed>>
     */
    private function inbox(string $username): array
    {
        $this->app->forgetScopedInstances();

        return $this->asUser($username)->getJson('/api/v1/notifications')->assertOk()->json('list');
    }

    /**
     * @param  array<string, mixed>  $patch
     */
    private function patchAs(string $username, string $taskId, array $patch): TestResponse
    {
        $url = '/api/v1/tasks/items/'.$taskId;
        $etag = (string) $this->asUser($username)->getJson($url)->assertOk()->json('etag');

        return $this->asUser($username)->patchJson($url, $patch, $this->withIfMatch($etag));
    }

    private function asUser(string $username): static
    {
        return $this->withBearer($username === 'bob' ? $this->userBearerToken() : $this->issueBearerTokenFor($username));
    }
}
