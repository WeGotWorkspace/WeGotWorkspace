<?php

declare(strict_types=1);

namespace App\Support;

/**
 * The numbers a native sync client paces itself to, from `config('wgw.traffic')`. One
 * doorbell loop is one signed-in account on one device. The server sees every loop behind
 * an address and a client does not, so the server stretches the intervals: all loops
 * together ring at most `native_doorbell_per_minute` times a minute.
 *
 * A native client uses the announced numbers as they are and never goes faster.
 *
 * @see docs/realtime-capacity.md
 */
final readonly class NativeTrafficBudget
{
    /** Seconds between two doorbell reads while someone works, nobody does, or power is saved. */
    private const ACTIVE = 6;

    private const IDLE = 15;

    private const BACKGROUND = 60;

    /** Seconds over which the first reads after a wake are spread. */
    private const JITTER = 5;

    public const MAX_INTERVAL = 600;

    /** @var array<string, array{doorbell: int, work: int}> per address and minute, 0 is unpaced */
    private const PROFILES = [
        // A third of the 60 a minute a shared host allows for the doorbell, as much for the
        // reads that follow a change, and the last third for files that go up and down.
        'shared' => ['doorbell' => 20, 'work' => 20],
        'standard' => ['doorbell' => 240, 'work' => 240],
        'off' => ['doorbell' => 0, 'work' => 0],
    ];

    private function __construct(
        public int $active,
        public int $idle,
        public int $background,
        public int $jitter,
        public int $work,
    ) {}

    /**
     * @param  int  $loops  doorbell loops behind the address
     * @param  int  $devices  devices behind the address
     */
    public static function forAddress(int $loops, int $devices): self
    {
        $profile = self::PROFILES[TrafficBudget::profile()];
        $doorbell = TrafficBudget::number(config('wgw.traffic.native_doorbell_per_minute'), $profile['doorbell']);
        $work = TrafficBudget::number(config('wgw.traffic.native_work_per_minute'), $profile['work']);
        $fairShare = $doorbell === 0 ? 0 : min(self::MAX_INTERVAL, (int) ceil(60 * max(1, $loops) / $doorbell));

        return new self(
            active: max(self::ACTIVE, $fairShare),
            idle: max(self::IDLE, $fairShare),
            background: max(self::BACKGROUND, $fairShare),
            jitter: max(self::JITTER, $fairShare),
            work: $work === 0 ? 0 : max(1, intdiv($work, max(1, $devices))),
        );
    }

    /** The part of the header that follows the browser's numbers. */
    public function header(): string
    {
        return 'native-active='.$this->active.'; native-idle='.$this->idle.'; native-background='.$this->background
            .'; native-jitter='.$this->jitter.'; native-work='.$this->work;
    }
}
