<?php

declare(strict_types=1);

namespace App\Services\Native;

use App\Http\Middleware\AuthenticateWgwApi;
use App\Services\Rtc\Signaling\RtcBrowserId;
use App\Support\NativeTrafficBudget;
use Illuminate\Contracts\Cache\LockProvider;
use Illuminate\Contracts\Cache\LockTimeoutException;
use Illuminate\Contracts\Cache\Repository;
use Illuminate\Http\Request;

/**
 * Which native devices poll from one address, so each can be told its share of what a
 * shared host allows that address. Kept in the cache for a week, under a keyed hash of the
 * address; it holds hashes and times only.
 *
 * The device id comes from the caller and can be made up, so it counts only with a signed-in
 * account, and one account counts for at most {@see MAX_LOOPS_PER_ACCOUNT} loops.
 */
final class NativeDevices
{
    /** Same shape as the browser id: 32 lowercase hex, made once per device. */
    public const HEADER = 'X-WGW-Native-Device';

    private const BUDGET_ATTRIBUTE = 'wgw.native.budget';

    /** A loop that was quiet this long is gone; twice the longest interval. */
    private const PRESENT_SECONDS = 2 * NativeTrafficBudget::MAX_INTERVAL;

    /** How long the busiest moment of an address is remembered: a Monday looks like last week. */
    private const PEAK_SECONDS = 8 * 86_400;

    /** A loop is written again at most this often. */
    private const WRITE_EVERY_SECONDS = 60;

    private const MAX_LOOPS_PER_ACCOUNT = 8;

    public function __construct(private readonly Repository $cache) {}

    /** @return non-empty-string|null */
    public static function idFrom(Request $request): ?string
    {
        return RtcBrowserId::read(['browserId' => $request->headers->get(self::HEADER)]);
    }

    /**
     * The budget for the native device behind this request, or null for a browser, a guest
     * or a request that is not signed in. The device is counted once per request.
     */
    public function budgetFor(Request $request): ?NativeTrafficBudget
    {
        $known = $request->attributes->get(self::BUDGET_ATTRIBUTE);
        if ($known instanceof NativeTrafficBudget) {
            return $known;
        }
        $device = self::idFrom($request);
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        $username = is_array($principal) && ($principal['role'] ?? '') !== 'guest' ? ($principal['username'] ?? null) : null;
        if ($device === null || ! is_string($username) || $username === '') {
            return null;
        }
        $budget = $this->seen((string) $request->ip(), $device, $username);
        $request->attributes->set(self::BUDGET_ATTRIBUTE, $budget);

        return $budget;
    }

    /** Counts one loop and returns the budget for it. */
    public function seen(string $address, string $device, string $username): NativeTrafficBudget
    {
        $key = 'native-devices:'.$this->hash(self::network($address));
        $account = substr($this->hash($username), 0, 16);
        $loop = $account.':'.substr($this->hash($device), 0, 16);
        $now = now()->getTimestamp();

        $state = $this->read($key, $now);
        $seenAt = $state['loops'][$loop] ?? null;
        $isNew = $seenAt === null;
        if ($isNew || $now - $seenAt >= self::WRITE_EVERY_SECONDS) {
            $state = $this->write($key, $loop, $account, $now) ?? $state;
        }

        // Someone who just came in says nothing about how many follow. After a night or a
        // weekend the whole office opens its laptops at once, so the first answer is for the
        // busiest moment of the past week, and later ones are for who is really there.
        $loops = count($state['loops']);
        $devices = $this->devices($state['loops']);

        return $isNew
            ? NativeTrafficBudget::forAddress(max($loops, $state['peak']), max($devices, $state['peakDevices']))
            : NativeTrafficBudget::forAddress($loops, $devices);
    }

    /** @return array{loops: array<string, int>, peak: int, peakDevices: int, peakAt: int}|null null when another request holds the lock */
    private function write(string $key, string $loop, string $account, int $now): ?array
    {
        $update = function () use ($key, $loop, $account, $now): array {
            $state = $this->read($key, $now);
            $ofAccount = array_filter(array_keys($state['loops']), static fn (string $id): bool => str_starts_with($id, $account.':'));
            if (isset($state['loops'][$loop]) || count($ofAccount) < self::MAX_LOOPS_PER_ACCOUNT) {
                $state['loops'][$loop] = $now;
            }
            $count = count($state['loops']);
            if ($count >= $state['peak'] || $now - $state['peakAt'] > self::PEAK_SECONDS) {
                $state['peak'] = $count;
                $state['peakDevices'] = $this->devices($state['loops']);
                $state['peakAt'] = $now;
            }
            $this->cache->put($key, $state, self::PEAK_SECONDS);

            return $state;
        };
        $store = $this->cache->getStore();
        if (! $store instanceof LockProvider) {
            return $update();
        }
        try {
            return $store->lock($key.':lock', 5)->block(1, $update);
        } catch (LockTimeoutException) {
            // The next request of this loop counts it.
            return null;
        }
    }

    /** @return array{loops: array<string, int>, peak: int, peakDevices: int, peakAt: int} */
    private function read(string $key, int $now): array
    {
        $stored = $this->cache->get($key);
        $loops = [];
        foreach (is_array($stored) && is_array($stored['loops'] ?? null) ? $stored['loops'] : [] as $loop => $seenAt) {
            if ($now - (int) $seenAt <= self::PRESENT_SECONDS) {
                $loops[(string) $loop] = (int) $seenAt;
            }
        }

        return [
            'loops' => $loops,
            'peak' => is_array($stored) ? (int) ($stored['peak'] ?? 0) : 0,
            'peakDevices' => is_array($stored) ? (int) ($stored['peakDevices'] ?? 0) : 0,
            'peakAt' => is_array($stored) ? (int) ($stored['peakAt'] ?? 0) : 0,
        ];
    }

    /** @param  array<string, int>  $loops  keyed `<account>:<device>` */
    private function devices(array $loops): int
    {
        return count(array_unique(array_map(static fn (string $id): string => substr($id, 17), array_keys($loops))));
    }

    /**
     * What one caller can send from: the IPv4 address, or the /64 of an IPv6 address, so a
     * member cannot mint a cache entry per address of their own prefix. An IPv4-mapped IPv6
     * address counts as its IPv4 address.
     */
    private static function network(string $address): string
    {
        $packed = @inet_pton($address);
        if ($packed === false) {
            return $address;
        }
        if (strlen($packed) === 16) {
            if (str_starts_with($packed, str_repeat("\0", 10)."\xff\xff")) {
                $packed = substr($packed, 12);
            } else {
                return bin2hex(substr($packed, 0, 8)).'/64';
            }
        }

        return (string) inet_ntop($packed);
    }

    private function hash(string $value): string
    {
        return hash_hmac('sha256', $value, 'wgw.native-devices|'.(string) config('app.key'));
    }
}
