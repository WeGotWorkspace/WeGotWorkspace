<?php

declare(strict_types=1);

namespace Tests\Feature\Rtc;

use App\Models\CollabMessage;
use App\Models\MeetPeer;
use App\Models\RtcRelayEvent;
use App\Services\Rtc\RtcHousekeepingService;
use Illuminate\Console\Scheduling\Event as ScheduledEvent;
use Illuminate\Console\Scheduling\Schedule;
use Illuminate\Support\Facades\Artisan;
use Tests\Support\WgwDatabaseTestCase;

final class RtcHousekeepingTest extends WgwDatabaseTestCase
{
    public function test_the_sweep_drops_ghost_peers_and_expired_telemetry(): void
    {
        $now = time();
        $this->seedPeer('ghost-peer', $now - 120);
        $this->seedPeer('live-peer', $now - 5);
        RtcRelayEvent::query()->insert([
            ['created_at' => $now - RtcRelayEvent::RETENTION_SECONDS - 1, 'channel' => 'meet', 'actor' => 'bob', 'reason' => 'failed', 'outcome' => 'issued'],
            ['created_at' => $now - 60, 'channel' => 'meet', 'actor' => 'bob', 'reason' => 'failed', 'outcome' => 'issued'],
        ]);
        $swept = (new RtcHousekeepingService)->sweep($now);

        $this->assertSame(1, $swept['peers']);
        $this->assertSame(1, $swept['relayEvents']);
        $this->assertSame(['live-peer'], MeetPeer::query()->pluck('peer_id')->all());
        $this->assertSame(1, RtcRelayEvent::query()->count());
    }

    public function test_the_scheduled_command_reports_what_it_removed(): void
    {
        $this->seedPeer('ghost-peer', time() - 120);

        $this->assertSame(0, Artisan::call('wgw:rtc:prune'));

        $this->assertStringContainsString('Pruned 1 stale signaling peer(s)', Artisan::output());
        $this->assertSame(0, MeetPeer::query()->count());
    }

    /**
     * #3038: live Yjs updates in `collab_messages` of a room nobody polls any
     * more are gone within one sweep after their 600 s retention.
     */
    public function test_the_sweep_drops_collab_updates_of_a_quiet_room_and_runs_every_five_minutes(): void
    {
        $now = time();
        CollabMessage::query()->insert([
            ['room' => str_repeat('a', 40), 'from_peer' => str_repeat('1', 16), 'to_peer' => '*', 'type' => 'yjs', 'payload' => 'old update', 'created_at' => $now - 601],
            ['room' => str_repeat('a', 40), 'from_peer' => str_repeat('1', 16), 'to_peer' => '*', 'type' => 'yjs', 'payload' => 'new update', 'created_at' => $now - 30],
        ]);

        (new RtcHousekeepingService)->sweep($now);

        $this->assertSame(['new update'], CollabMessage::query()->pluck('payload')->all());
        // withSchedule registers events inside Artisan::starting, so boot the console first.
        Artisan::call('schedule:list');
        $event = collect(app(Schedule::class)->events())
            ->first(static fn (ScheduledEvent $event): bool => str_contains((string) $event->command, 'wgw:rtc:prune'));
        $this->assertInstanceOf(ScheduledEvent::class, $event);
        $this->assertSame('*/5 * * * *', $event->expression);
    }

    private function seedPeer(string $peerId, int $seenAt): void
    {
        MeetPeer::query()->insert([
            'room' => 'room-a',
            'peer_id' => $peerId,
            'name' => 'Peer',
            'owner_user' => 'u:bob',
            'seen_at' => $seenAt,
        ]);
    }
}
