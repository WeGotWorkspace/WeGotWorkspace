<?php

declare(strict_types=1);

namespace Tests\Feature\Notify;

use App\Models\Notification;
use App\Services\Notify\NotificationCopyFormatter;
use App\Services\Notify\NotificationInboxService;
use App\Services\Notify\NotificationSource;
use App\Services\Notify\VapidPushService;
use Illuminate\Log\Events\MessageLogged;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;
use Tests\Support\Notify\FakeNotificationSource;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Notifications built from their source at read time (#3034): the inbox and
 * Web Push word a row from what its source resolves to for the reader, show
 * a neutral line when the source is gone, and serve rows without references
 * as before.
 */
final class NotificationViewsTest extends WgwDatabaseTestCase
{
    private const LIVE = ['actor' => 'Anna', 'channelName' => 'marketing', 'snippet' => 'Can you look at the quote?', 'isDm' => false];

    public function test_a_row_without_references_is_served_as_today(): void
    {
        $this->useSource(new FakeNotificationSource);
        $row = $this->row(['actor' => 'Bob', 'channelName' => 'general', 'snippet' => 'Stored text', 'isDm' => false]);

        $item = $this->inboxItem('alice');

        // MySQL's JSON column does not keep key order.
        $this->assertEquals($row->data, $item['data']);
        $this->assertSame(NotificationCopyFormatter::forNotification($row)['title'], $item['title']);
    }

    public function test_a_live_source_is_worded_from_what_it_resolves_to(): void
    {
        $this->useSource(new FakeNotificationSource(['m1' => self::LIVE]));
        $row = $this->row(['fakeRef' => 'm1']);
        $expected = NotificationCopyFormatter::format('chat', 'message_posted', self::LIVE);

        $item = $this->inboxItem('alice');
        $push = app(VapidPushService::class)->pushPayload($row);

        $this->assertSame(self::LIVE, $item['data']);
        $this->assertSame($expected['title'], $item['title']);
        $this->assertSame($expected['body'], $item['body']);
        $this->assertSame(self::LIVE, $push['data']);
        $this->assertSame($expected['title'], $push['title']);
        $this->assertSame((string) $expected['body'], $push['body']);
    }

    public function test_a_gone_source_shows_the_neutral_line(): void
    {
        $this->useSource(new FakeNotificationSource);
        $row = $this->row(['fakeRef' => 'deleted']);

        $item = $this->inboxItem('alice');
        $push = app(VapidPushService::class)->pushPayload($row);

        $this->assertNull($item['data']);
        $this->assertSame('New chat message', $item['title']);
        $this->assertNull($item['body']);
        $this->assertNull($push['data']);
        $this->assertSame('New chat message', $push['title']);
        $this->assertSame('', $push['body']);
    }

    public function test_a_failing_source_shows_the_neutral_line_for_that_row_only(): void
    {
        /** @var list<array{string, string}> $logged */
        $logged = [];
        Log::listen(function (MessageLogged $event) use (&$logged): void {
            $logged[] = [$event->level, $event->message];
        });
        $this->useSource(new FakeNotificationSource(['m1' => self::LIVE]));
        $this->row(['fakeRef' => 'm1'], '-2 minutes');
        $this->row(['fakeRef' => 'throws'], '-1 minute');

        $list = app(NotificationInboxService::class)->list('alice')['list'];

        $this->assertCount(2, $list);
        $this->assertNull($list[0]['data']);
        $this->assertSame('New chat message', $list[0]['title']);
        $this->assertSame(self::LIVE, $list[1]['data']);
        $this->assertSame([['error', 'notification_source_failed']], array_values(array_filter(
            $logged,
            fn (array $entry): bool => $entry[1] === 'notification_source_failed',
        )));
    }

    public function test_the_inbox_resolves_each_kind_in_one_batch(): void
    {
        $source = new FakeNotificationSource(['m1' => self::LIVE]);
        $this->useSource($source);
        for ($n = 0; $n < 30; $n++) {
            $this->row(['fakeRef' => 'm1'], "-{$n} seconds");
        }

        app(NotificationInboxService::class)->list('alice');

        $this->assertSame([['alice', 30]], $source->calls);
    }

    private function useSource(FakeNotificationSource $source): void
    {
        $this->app->instance(FakeNotificationSource::class, $source);
        $this->app->tag([FakeNotificationSource::class], NotificationSource::TAG);
    }

    /**
     * @return array<string, mixed>
     */
    private function inboxItem(string $username): array
    {
        $list = app(NotificationInboxService::class)->list($username)['list'];
        $this->assertCount(1, $list);

        return $list[0];
    }

    /**
     * @param  array<string, mixed>  $data
     */
    private function row(array $data, string $age = 'now'): Notification
    {
        return Notification::query()->create([
            'id' => (string) Str::ulid(),
            'principal' => 'alice',
            'event_id' => (string) Str::ulid(),
            'domain' => 'chat',
            'action' => 'message_posted',
            'data' => $data,
            'title' => 'New chat message',
            'body' => null,
            'navigate' => '/chat',
            'tag' => null,
            'dedupe_key' => 'chat.message_posted:'.Str::random(8),
            'created_at' => Carbon::now()->modify($age),
        ]);
    }
}
