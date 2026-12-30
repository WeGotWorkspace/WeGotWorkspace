<?php

declare(strict_types=1);

namespace Tests\Feature\Tasks;

use App\Models\Notification;
use App\Services\Notify\NotificationViews;
use Tests\Support\Threads\TaskThreadFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * `tasks.mentioned` (#2591). bob owns "Groceries", alice writes, carol reads,
 * dave sees nothing.
 */
final class TaskThreadMentionNotifyTest extends WgwDatabaseTestCase
{
    use TaskThreadFixtures;

    private string $taskId;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTaskThreads();
        $this->taskId = $this->createTask('bob', $this->groceries(), 'Milk');
    }

    public function test_a_mentioned_list_reader_gets_one_row_per_task(): void
    {
        $this->comment('alice', $this->taskId, 'carol, oat?', ['mentions' => [['id' => 'carol']]])->assertSucceeded();
        $this->comment('alice', $this->taskId, 'carol, still oat?', ['mentions' => [['id' => 'carol']]])->assertSucceeded();

        $rows = Notification::query()->where('principal', 'carol')->where('action', 'mentioned')->get();
        $this->assertCount(1, $rows);
        $this->assertSame('tasks', $rows[0]->domain);
        $this->assertSame('mentioned', $rows[0]->action);
        // Rows keep references; the bell resolves the text (#3034).
        $views = app(NotificationViews::class);
        $views->prime([$rows[0]]);
        $shown = $views->of($rows[0]);
        $this->assertSame('Alice mentioned you on Milk', $shown->title);
        $this->assertStringContainsString('still oat', (string) $shown->body);
        $this->assertStringContainsString($this->taskId, $rows[0]->navigate);
    }

    public function test_someone_outside_the_list_is_dropped_and_never_notified(): void
    {
        $this->comment('alice', $this->taskId, 'dave?', ['mentions' => [['id' => 'dave']]])->assertSucceeded();

        $this->assertSame(0, Notification::query()->where('principal', 'dave')->count());
    }

    public function test_the_author_is_never_notified_and_no_mention_means_no_row(): void
    {
        $this->comment('alice', $this->taskId, 'me', ['mentions' => [['id' => 'alice']]])->assertSucceeded();
        $this->comment('alice', $this->taskId, 'plain')->assertSucceeded();

        $this->assertSame(0, Notification::query()->where('action', 'mentioned')->count());
    }
}
