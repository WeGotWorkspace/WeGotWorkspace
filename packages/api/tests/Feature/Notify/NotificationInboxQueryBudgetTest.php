<?php

declare(strict_types=1);

namespace Tests\Feature\Notify;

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
                'data' => $action === 'alert_due'
                    ? ['uid' => "uid-{$n}", 'start' => '2026-09-12T12:15:00+00:00', 'end' => null]
                    : ['actor' => 'Bob', 'summary' => "Item {$n}"],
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
        $this->assertLessThanOrEqual(20, $queries);
    }
}
