<?php

declare(strict_types=1);

namespace Tests\Feature\Notify;

use App\Events\EventDispatch;
use App\Events\WorkspaceEvent;
use App\Models\Notification;
use App\Models\NotificationDelivery;
use App\Services\Notify\NotificationRetention;
use Illuminate\Console\Scheduling\Schedule;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Artisan;
use Tests\Support\WgwDatabaseTestCase;

final class NotificationRetentionTest extends WgwDatabaseTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        $this->seedWgwUser('bob', displayName: 'Bob');
        $this->seedWgwUser('alice', displayName: 'Alice');
    }

    protected function tearDown(): void
    {
        Carbon::setTestNow();
        parent::tearDown();
    }

    public function test_prune_deletes_notifications_older_than_the_keep_period_with_their_deliveries(): void
    {
        Carbon::setTestNow('2026-09-01 10:00:00');
        $this->notify('old', 'An old chat excerpt');
        Carbon::setTestNow('2026-12-01 09:00:00');
        $this->notify('recent', 'A recent chat excerpt');
        $this->assertSame(2, Notification::query()->count());
        $this->assertSame(2, NotificationDelivery::query()->count());

        Carbon::setTestNow('2026-12-22 10:00:00');
        $this->assertSame(0, Artisan::call('wgw:notify:prune'));
        $this->assertStringContainsString('Deleted 1 notification(s) older than 90 days.', Artisan::output());

        $left = Notification::query()->pluck('title')->all();
        $this->assertSame(['recent was shared with you'], $left);
        $this->assertSame(1, NotificationDelivery::query()->count());
        $this->assertSame(0, NotificationDelivery::query()->whereNotIn('notification_id', Notification::query()->pluck('id'))->count());
    }

    public function test_a_notification_one_day_inside_the_period_stays(): void
    {
        Carbon::setTestNow('2026-12-22 10:00:00');
        Carbon::setTestNow(Carbon::now()->subDays(NotificationRetention::KEEP_DAYS - 1));
        $this->notify('edge', 'Still inside');

        Carbon::setTestNow('2026-12-22 10:00:00');
        $this->assertSame(0, app(NotificationRetention::class)->prune());
        $this->assertSame(1, Notification::query()->count());
    }

    public function test_prune_is_scheduled_daily(): void
    {
        Artisan::call('list');
        $events = app(Schedule::class)->events();
        $prune = array_values(array_filter($events, fn ($event): bool => str_contains((string) $event->command, 'wgw:notify:prune')));

        $this->assertCount(1, $prune);
        $this->assertSame('0 0 * * *', $prune[0]->expression);
    }

    private function notify(string $name, string $body): void
    {
        app(EventDispatch::class)->fire(WorkspaceEvent::make(
            actor: 'bob',
            domain: 'docs',
            action: 'shared',
            target: '/users/bob/'.$name.'.md',
            data: [
                'recipients' => ['alice'],
                'title' => $name.' was shared with you',
                'body' => $body,
                'navigate' => '/docs',
                'tag' => 'docs.shared:'.$name,
            ],
        ));
    }
}
