<?php

declare(strict_types=1);

namespace App\Support;

use Illuminate\Cache\RateLimiter;

/**
 * Laravel's rate limiter, with each window counted under its own cache key.
 *
 * Laravel keeps one counter per limit key and relies on that counter's expiry to start the
 * next window. On the file store a racing increment can write the counter back without an
 * expiry (`FileStore::increment` writes `time ?? 0`, and 0 is "forever"). The counter then
 * adds up across windows until a person is refused for traffic from earlier minutes (#2975).
 *
 * Here the counter key carries the window: the `:timer` key (written only with `add`, so it
 * always expires) holds the window's end, and the counter lives at `<key>:<window end>`. A
 * counter that loses its expiry is orphaned when its window ends, and the next window starts
 * at 0. The counter's own TTL runs a little past the window, so live counters still expire.
 */
final class WindowedRateLimiter extends RateLimiter
{
    /** Seconds a counter outlives its window, so a read in the window's last second still counts. */
    private const COUNTER_GRACE_SECONDS = 5;

    /** Takes over the cache and the named limiters (`RateLimiter::for`) of the limiter it replaces. */
    public static function replacing(RateLimiter $limiter): self
    {
        $windowed = new self($limiter->cache);
        $windowed->limiters = $limiter->limiters;

        return $windowed;
    }

    public function increment($key, $decaySeconds = 60, $amount = 1)
    {
        $key = $this->cleanRateLimiterKey($key);
        $endsAt = $this->availableAt($decaySeconds);

        $window = $this->openWindow($key, $endsAt, $decaySeconds);
        $counter = $this->counterKey($key, $window);
        $ttl = max(1, $window - $this->currentTime()) + self::COUNTER_GRACE_SECONDS;

        $added = $this->withoutSerializationOrCompression(
            fn () => $this->cache->add($counter, 0, $ttl)
        );

        $hits = (int) $this->cache->increment($counter, $amount);

        if (! $added && $hits == $amount) {
            $this->withoutSerializationOrCompression(
                fn () => $this->cache->put($counter, $amount, $ttl)
            );
        }

        return $hits;
    }

    public function attempts($key)
    {
        $key = $this->cleanRateLimiterKey($key);
        $window = $this->windowEnd($key);
        if ($window === null) {
            return 0;
        }

        return $this->withoutSerializationOrCompression(
            fn () => $this->cache->get($this->counterKey($key, $window), 0)
        );
    }

    public function resetAttempts($key)
    {
        $key = $this->cleanRateLimiterKey($key);
        $window = $this->windowEnd($key);
        // The plain key is where Laravel kept the count before windows; clear it as well.
        $this->cache->forget($key);

        return $window === null || $this->cache->forget($this->counterKey($key, $window));
    }

    /**
     * The end of the current window. The caller that wins the timer `add` owns `$endsAt`; a loser
     * reads the winner's value. `FileStore::add` returns false on lock contention and a read can
     * miss a timer still being written, so retry before falling back to the local `$endsAt`
     * (only reached when the timer keeps expiring or stays unreadable).
     */
    private function openWindow(string $key, int $endsAt, \DateTimeInterface|\DateInterval|int $decaySeconds): int
    {
        for ($try = 0; $try < 5; $try++) {
            if ($this->cache->add($key.':timer', $endsAt, $decaySeconds)) {
                return $endsAt;
            }

            $window = $this->windowEnd($key);
            if ($window !== null) {
                return $window;
            }

            usleep(1000);
        }

        return $endsAt;
    }

    private function windowEnd(string $key): ?int
    {
        $end = $this->cache->get($key.':timer');

        return is_numeric($end) ? (int) $end : null;
    }

    private function counterKey(string $key, int $window): string
    {
        return $key.':'.$window;
    }
}
