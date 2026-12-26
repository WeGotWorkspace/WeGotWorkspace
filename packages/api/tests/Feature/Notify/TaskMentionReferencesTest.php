<?php

declare(strict_types=1);

namespace Tests\Feature\Notify;

use App\Models\Notification;
use App\Models\Principal;
use App\Services\Notify\VapidPushService;
use Illuminate\Support\Facades\DB;
use Tests\Support\Threads\TaskThreadFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * tasks.mentioned keeps references, not text (#3034, chunk B4): a row stores
 * the task id, the comment's entry id and the author's username; the bell and
 * Web Push word it from the task and the comment as the reader sees them now.
 *
 * bob owns "Groceries", alice writes, carol reads.
 */
final class TaskMentionReferencesTest extends WgwDatabaseTestCase
{
    use TaskThreadFixtures;

    private const SENTINEL = 'Sentinel-9c3e';

    private string $listId;

    private string $taskId;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTaskThreads();
        $this->listId = $this->groceries();
        $this->taskId = $this->createTask('bob', $this->listId, 'Milk');
    }

    public function test_a_mention_row_holds_no_comment_title_or_names(): void
    {
        // Concatenated in PHP: `||` is OR on MySQL.
        foreach (Principal::query()->where('uri', 'principals/alice')->get() as $principal) {
            $principal->update(['displayname' => $principal->displayname.' '.self::SENTINEL]);
        }
        $entryId = $this->mention('carol, oat? '.self::SENTINEL);

        $row = $this->row('carol');
        $this->assertStringNotContainsString(
            strtolower(self::SENTINEL),
            strtolower(json_encode(DB::table('notifications')->where('id', $row->id)->first(), JSON_THROW_ON_ERROR)),
        );
        $this->assertSame('You were mentioned on a task', $row->title);
        $this->assertNull($row->body);
        $this->assertIsArray($row->data);
        foreach (['actor', 'summary', 'snippet'] as $key) {
            $this->assertArrayNotHasKey($key, $row->data);
        }
        $this->assertSame('alice', $row->data['actorUsername'] ?? null);
        $this->assertSame($this->taskId, $row->data['subjectId'] ?? null);
        $this->assertSame($entryId, $row->data['entryId'] ?? null);
    }

    public function test_the_bell_and_push_show_the_same_text_as_before(): void
    {
        $this->mention('carol, oat?');
        $this->mention('carol, still oat?');

        $item = $this->inbox('carol')[0];
        $this->assertSame('Alice mentioned you on Milk', $item['title']);
        $this->assertSame('carol, still oat?', $item['body']);
        $this->assertSame('Alice', $item['data']['actor']);
        $this->assertSame('Milk', $item['data']['summary']);

        $this->app->forgetScopedInstances();
        $push = app(VapidPushService::class)->pushPayload($this->row('carol'));
        $this->assertSame('Alice mentioned you on Milk', $push['title']);
        $this->assertSame('carol, still oat?', $push['body']);
    }

    public function test_an_edited_comment_and_a_renamed_task_show_as_they_are_now(): void
    {
        $entryId = $this->mention('carol, oat?');
        $this->asUser('alice')->patchJson($this->threadUrl($this->taskId, 'entries/'.$entryId), ['body' => 'carol, soy?'])->assertOk();
        $url = '/api/v1/tasks/items/'.$this->taskId;
        $etag = (string) $this->asUser('bob')->getJson($url)->assertOk()->json('etag');
        $this->asUser('bob')->patchJson($url, ['title' => 'Soy milk'], ['If-Match' => $etag])->assertOk();

        $item = $this->inbox('carol')[0];
        $this->assertSame('Alice mentioned you on Soy milk', $item['title']);
        $this->assertSame('carol, soy?', $item['body']);
    }

    public function test_a_deleted_comment_keeps_the_line_without_its_text(): void
    {
        $entryId = $this->mention('carol, oat?');
        $this->asUser('alice')->deleteJson($this->threadUrl($this->taskId, 'entries/'.$entryId))->assertSuccessful();

        $item = $this->inbox('carol')[0];
        $this->assertSame('Alice mentioned you on Milk', $item['title']);
        $this->assertNull($item['body']);
    }

    public function test_a_task_moved_to_another_list_keeps_the_line_without_the_old_comment(): void
    {
        // The thread belongs to the list, so the comment stays behind.
        $other = $this->createList('bob', 'Other');
        $this->asUser('bob')->patchJson('/api/v1/tasks/tasklists/'.$other, ['shareWith' => [
            'carol' => ['mayWriteAll' => false],
        ]])->assertOk();
        $this->mention('carol, oat?');
        $this->moveTask('bob', $this->taskId, $other)->assertOk();

        $item = $this->inbox('carol')[0];
        $this->assertSame('Alice mentioned you on Milk', $item['title']);
        $this->assertNull($item['body']);
    }

    public function test_a_deleted_task_shows_the_neutral_line(): void
    {
        $this->mention('carol, oat?');
        $url = '/api/v1/tasks/items/'.$this->taskId;
        $etag = (string) $this->asUser('bob')->getJson($url)->assertOk()->headers->get('ETag');
        $this->asUser('bob')->withHeader('If-Match', $etag)->deleteJson($url)->assertSuccessful();

        $item = $this->inbox('carol')[0];
        $this->assertSame('You were mentioned on a task', $item['title']);
        $this->assertNull($item['body']);
        $this->assertNull($item['data']);
    }

    public function test_a_reader_who_lost_the_list_sees_the_neutral_line(): void
    {
        $this->mention('carol, oat?');
        $this->asUser('bob')->patchJson('/api/v1/tasks/tasklists/'.$this->listId, ['shareWith' => [
            'carol' => null,
        ]])->assertOk();

        $item = $this->inbox('carol')[0];
        $this->assertSame('You were mentioned on a task', $item['title']);
        $this->assertNull($item['body']);
        $this->assertNull($item['data']);
    }

    public function test_a_row_written_before_references_still_shows_its_stored_text(): void
    {
        $this->mention('carol, oat?');
        Notification::query()->where('principal', 'carol')->update(['data' => json_encode([
            'actor' => 'Alice', 'summary' => 'Title back then', 'snippet' => 'old text', 'subjectId' => $this->taskId,
        ], JSON_THROW_ON_ERROR)]);

        $this->assertSame('Alice mentioned you on Title back then', $this->inbox('carol')[0]['title']);
    }

    /** Posts alice's comment mentioning carol; returns its entry id. */
    private function mention(string $body): string
    {
        return (string) $this->comment('alice', $this->taskId, $body, ['mentions' => [['id' => 'carol']]])
            ->assertCreated()
            ->json('id');
    }

    private function row(string $principal): Notification
    {
        $row = Notification::query()->where('principal', $principal)->where('action', 'mentioned')->first();
        $this->assertNotNull($row);

        return $row;
    }

    /**
     * @return list<array<string, mixed>>
     */
    private function inbox(string $username): array
    {
        $this->app->forgetScopedInstances();

        return array_values(array_filter(
            (array) $this->asUser($username)->getJson('/api/v1/notifications')->assertOk()->json('list'),
            static fn (array $item): bool => $item['action'] === 'mentioned',
        ));
    }
}
