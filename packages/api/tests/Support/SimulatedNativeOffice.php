<?php

declare(strict_types=1);

namespace Tests\Support;

use App\Services\Native\NativeDevices;
use App\Support\NativeTrafficBudget;
use Illuminate\Support\Carbon;

/**
 * An office of Macs behind one address that keep to the budget the server announces, second
 * by second. Every request is logged: doorbell reads, and the reads that follow a ring or a
 * wake. Budgets come from the real {@see NativeDevices}.
 */
final class SimulatedNativeOffice
{
    private const ADDRESS = '192.0.2.10';

    /** One FileNode/changes and two FileNode/get calls. */
    private const READS_PER_RING = 3;

    /** @var list<int> second of every request */
    public array $requests = [];

    /** @var array<string, array{mac: int, tier: 'active'|'idle'|'background', next: int|null, budget: NativeTrafficBudget, seen: int}> */
    private array $loops = [];

    /** @var array<int, array{queue: list<string>, sent: list<int>}> per Mac; a queue entry names the loop it is for */
    private array $work = [];

    private int $version = 0;

    /** @var array<string, int> loop => the version it has fully read */
    public array $synced = [];

    /** @param  NativeTrafficBudget  $firstBudget  what a client assumes before the server ever answered */
    public function __construct(private readonly NativeDevices $devices, private readonly int $macs, private readonly int $domains, NativeTrafficBudget $firstBudget, int $seed = 7)
    {
        mt_srand($seed);
        for ($mac = 0; $mac < $macs; $mac++) {
            $this->work[$mac] = ['queue' => [], 'sent' => []];
            for ($domain = 0; $domain < $domains; $domain++) {
                $this->loops[$mac.'-'.$domain] = ['mac' => $mac, 'tier' => 'idle', 'next' => null, 'budget' => $firstBudget, 'seen' => 0];
            }
        }
    }

    public function now(): int
    {
        return Carbon::now()->getTimestamp();
    }

    /** Every Mac wakes somewhere in the given number of seconds. */
    public function wake(int $within): void
    {
        foreach (array_keys($this->work) as $mac) {
            $at = $this->now() + mt_rand(0, $within);
            foreach ($this->loops as $id => $loop) {
                if ($loop['mac'] === $mac) {
                    $this->loops[$id]['next'] = $at + mt_rand(0, $loop['budget']->jitter);
                }
            }
        }
    }

    public function sleep(): void
    {
        foreach (array_keys($this->loops) as $id) {
            $this->loops[$id]['next'] = null;
        }
    }

    /** @param  'active'|'idle'|'background'  $tier */
    public function tier(string $tier, int $macs): void
    {
        foreach ($this->loops as $id => $loop) {
            if ($loop['mac'] < $macs) {
                $this->loops[$id]['tier'] = $tier;
            }
        }
    }

    /** A change that every loop has to hear about. */
    public function change(): int
    {
        return ++$this->version;
    }

    public function run(int $seconds): void
    {
        for ($i = 0; $i < $seconds; $i++) {
            $now = $this->now();
            foreach (array_keys($this->loops) as $id) {
                if ($this->loops[$id]['next'] !== null && $this->loops[$id]['next'] <= $now) {
                    $this->doorbell($id, $now);
                }
            }
            foreach (array_keys($this->work) as $mac) {
                $this->work($mac, $now);
            }
            Carbon::setTestNow(Carbon::now()->addSecond());
        }
    }

    /** The most requests in any 60 seconds since the given moment. */
    public function busiestMinute(int $since = 0): int
    {
        $times = array_values(array_filter($this->requests, static fn (int $at): bool => $at >= $since));
        $most = 0;
        $from = 0;
        foreach ($times as $index => $at) {
            while ($times[$from] <= $at - 60) {
                $from++;
            }
            $most = max($most, $index - $from + 1);
        }

        return $most;
    }

    public function loopCount(): int
    {
        return $this->macs * $this->domains;
    }

    private function doorbell(string $id, int $now): void
    {
        $this->answer($id, $now);
        $loop = $this->loops[$id];
        if ($loop['seen'] < $this->version) {
            $this->loops[$id]['seen'] = $this->version;
            array_push($this->work[$loop['mac']]['queue'], ...array_fill(0, self::READS_PER_RING, $id));
        }
        $this->loops[$id]['next'] = $now + $this->loops[$id]['budget']->{$loop['tier']};
    }

    private function work(int $mac, int $now): void
    {
        $this->work[$mac]['sent'] = array_values(array_filter($this->work[$mac]['sent'], static fn (int $at): bool => $at > $now - 60));
        while ($this->work[$mac]['queue'] !== []) {
            $id = $this->work[$mac]['queue'][0];
            $limit = $this->loops[$id]['budget']->work;
            if ($limit > 0 && count($this->work[$mac]['sent']) >= $limit) {
                return;
            }
            array_shift($this->work[$mac]['queue']);
            $this->work[$mac]['sent'][] = $now;
            $this->answer($id, $now);
            if (! in_array($id, $this->work[$mac]['queue'], true)) {
                $this->synced[$id] = $this->loops[$id]['seen'];
            }
        }
    }

    private function answer(string $id, int $now): void
    {
        $this->requests[] = $now;
        [$mac, $domain] = explode('-', $id);
        // Two domains on one Mac are two accounts with one device id.
        $this->loops[$id]['budget'] = $this->devices->seen(self::ADDRESS, md5('mac'.$mac), 'user'.$mac.'-'.$domain);
    }
}
