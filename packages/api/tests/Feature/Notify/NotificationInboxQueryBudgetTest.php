<?php

declare(strict_types=1);

namespace Tests\Feature\Notify;

use App\Models\JmapFileNode;
use App\Models\Notification;
use App\Services\Notify\NotificationInboxService;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Building notifications from their source (#3034) must not cost a query per
 * row: a full inbox of every kind stays within a fixed number of queries.
 */
final class NotificationInboxQueryBudgetTest extends WgwDatabaseTestCase
{
    private const KINDS = [
        ['chat', 'message_posted'], ['chat', 'mentioned'], ['meet', 'started'],
        ['docs', 'shared'], ['docs', 'thread_activity'], ['docs', 'mentioned'], ['sheets', 'mentioned'],
        ['tasks', 'mentioned'], ['tasks', 'assigned'], ['tasks', 'status_changed'], ['tasks', 'alert_due'],
        ['calendar', 'alert_due'], ['calendar', 'invite'], ['calendar', 'rsvp'],
        ['calendar', 'shared'], ['notes', 'shared'], ['tasks', 'list_shared'],
    ];

    public function test_a_mixed_inbox_of_100_rows_stays_within_20_queries(): void
    {
        for ($n = 0; $n < 100; $n++) {
            [$domain, $action] = self::KINDS[$n % count(self::KINDS)];
            Notification::query()->create([
                'id' => (string) Str::ulid(),
                'principal' => 'alice',
                'event_id' => (string) Str::ulid(),
                'domain' => $domain,
                'action' => $action,
                'data' => $this->dataFor($domain, $action, $n),
                'title' => 'Notification',
                'body' => null,
                'navigate' => '/'.$domain,
                'tag' => null,
                'dedupe_key' => "{$domain}.{$action}:{$n}",
                'created_at' => Carbon::now()->subSeconds($n),
            ]);
        }
        $inbox = app(NotificationInboxService::class);

        DB::connection('wgw')->enableQueryLog();
        DB::enableQueryLog();
        $list = $inbox->list('alice')['list'];
        $queries = count(DB::connection('wgw')->getQueryLog()) + count(DB::getQueryLog());

        $this->assertCount(100, $list);
        // Docs rows are resolved (bob has no account here: his username names him) from their own file, not served from stored text.
        $shared = array_values(array_filter($list, static fn (array $item): bool => $item['domain'] === 'docs' && $item['action'] === 'shared'));
        $this->assertNotEmpty($shared);
        foreach ($shared as $item) {
            $this->assertMatchesRegularExpression('/^bob shared doc-\d+\.md with you$/', $item['title']);
        }
        $this->assertLessThanOrEqual(20, $queries);
    }

    /**
     * Rows of a kind with a source point at their own subject; the others keep text.
     *
     * @return array<string, mixed>
     */
    private function dataFor(string $domain, string $action, int $n): array
    {
        if ($action === 'alert_due') {
            return ['uid' => "uid-{$n}", 'start' => '2026-09-12T12:15:00+00:00', 'end' => null];
        }
        if (! in_array($domain, ['docs', 'sheets'], true)) {
            return ['actor' => 'Bob', 'summary' => "Item {$n}"];
        }
        $nodeId = 'fn-'.str_pad(dechex($n), 32, '0', STR_PAD_LEFT);
        JmapFileNode::query()->create([
            'node_id' => $nodeId,
            'storage_key' => "users/alice/docs/doc-{$n}.md",
            'name' => "doc-{$n}.md",
            'is_dir' => false,
            'hash_pending' => false,
            'created_seq' => $n + 1,
            'change_seq' => $n + 1,
        ]);
        $messageId = (string) Str::ulid();

        return match ($action) {
            'shared' => ['actorUsername' => 'bob', 'shareId' => (string) $n, 'nodeId' => $nodeId],
            'mentioned' => ['actorUsername' => 'bob', 'nodeId' => $nodeId, 'subjectId' => $messageId, 'messageId' => $messageId, 'kind' => 'comment'],
            default => ['actorUsername' => 'bob', 'nodeId' => $nodeId, 'threadId' => $messageId, 'messageId' => $messageId, 'kind' => 'comment', 'isReply' => false],
        };
    }
}
