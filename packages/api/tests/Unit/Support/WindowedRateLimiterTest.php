<?php

declare(strict_types=1);

namespace Tests\Unit\Support;

use App\Http\RateLimiting\RtcRoomRateLimiters;
use App\Http\RateLimiting\WgwApiRateLimiters;
use App\Support\WindowedRateLimiter;
use Illuminate\Cache\FileStore;
use Illuminate\Cache\RateLimiter;
use Illuminate\Cache\Repository;
use Illuminate\Filesystem\Filesystem;
use Illuminate\Support\Facades\RateLimiter as RateLimiterFacade;
use Tests\TestCase;

/**
 * A rate-limit counter that lost its expiry on the file store must not carry into the next window (#2975).
 */
final class WindowedRateLimiterTest extends TestCase
{
    private const KEY = 'u:alice|room-1';

    private string $dir;

    private Repository $cache;

    protected function setUp(): void
    {
        parent::setUp();
        $this->dir = sys_get_temp_dir().'/wgw-windowed-limiter-'.bin2hex(random_bytes(4));
        $this->cache = new Repository(new FileStore(new Filesystem, $this->dir));
    }

    protected function tearDown(): void
    {
        (new Filesystem)->deleteDirectory($this->dir);
        parent::tearDown();
    }

    public function test_every_rate_limit_uses_the_windowed_limiter_and_keeps_its_named_limits(): void
    {
        $this->assertInstanceOf(WindowedRateLimiter::class, $this->app->make(RateLimiter::class));
        $this->assertInstanceOf(WindowedRateLimiter::class, RateLimiterFacade::getFacadeRoot());
        $this->assertNotNull(RateLimiterFacade::limiter(WgwApiRateLimiters::API));
        $this->assertNotNull(RateLimiterFacade::limiter(RtcRoomRateLimiters::ROOMS));
    }

    public function test_a_counter_that_lost_its_expiry_starts_over_in_the_next_window(): void
    {
        $limiter = new WindowedRateLimiter($this->cache);
        $limiter->hit(self::KEY, 60);
        $this->loseExpiry($this->counterKey(), 1499);

        $limiter->hit(self::KEY, 60);
        $this->assertTrue($limiter->tooManyAttempts(self::KEY, 1500), 'the stuck count still applies in its own window');

        $this->travel(61)->seconds();
        $this->assertFalse($limiter->tooManyAttempts(self::KEY, 1500));
        $limiter->hit(self::KEY, 60);
        $limiter->hit(self::KEY, 60);
        $this->assertSame(2, (int) $limiter->attempts(self::KEY));
    }

    public function test_laravels_own_limiter_keeps_counting_a_counter_that_lost_its_expiry(): void
    {
        // The bug this class exists for: the plain counter adds up across windows.
        $limiter = new RateLimiter($this->cache);
        $limiter->hit(self::KEY, 60);
        $this->loseExpiry(self::KEY, 1498);

        $this->travel(61)->seconds();
        $limiter->hit(self::KEY, 60);
        $limiter->hit(self::KEY, 60);

        $this->assertTrue($limiter->tooManyAttempts(self::KEY, 1500));
    }

    public function test_counts_reset_and_clear_like_laravels_limiter(): void
    {
        $limiter = new WindowedRateLimiter($this->cache);
        $this->assertSame(0, (int) $limiter->attempts(self::KEY));

        foreach (range(1, 3) as $hit) {
            $this->assertSame($hit, $limiter->hit(self::KEY, 60));
        }
        $this->assertTrue($limiter->tooManyAttempts(self::KEY, 3));
        $this->assertSame(0, $limiter->remaining(self::KEY, 3));
        $this->assertGreaterThan(0, $limiter->availableIn(self::KEY));

        $limiter->resetAttempts(self::KEY);
        $this->assertSame(0, (int) $limiter->attempts(self::KEY));

        $limiter->hit(self::KEY, 60);
        $limiter->clear(self::KEY);
        $this->assertSame(0, (int) $limiter->attempts(self::KEY));
        $this->assertSame(0, $limiter->availableIn(self::KEY));
    }

    public function test_increment_adds_the_given_amount_within_one_window(): void
    {
        $limiter = new WindowedRateLimiter($this->cache);

        $this->assertSame(500, $limiter->increment(self::KEY, 60, 500));
        $this->assertSame(800, $limiter->increment(self::KEY, 60, 300));
        $this->assertSame(800, (int) $limiter->attempts(self::KEY));
    }

    public function test_a_hit_counts_in_the_window_another_request_is_still_opening(): void
    {
        // Another request holds the timer: our add fails and the first read finds no timer yet,
        // then the other request's window (ending later than ours would) becomes visible.
        $otherWindowEnd = now()->getTimestamp() + 45;
        $store = new class(new Filesystem, $this->dir, self::KEY.':timer', $otherWindowEnd) extends FileStore
        {
            private bool $timerHidden = true;

            public function __construct(Filesystem $files, string $directory, private string $timer, private int $otherEnd)
            {
                parent::__construct($files, $directory);
            }

            public function add($key, $value, $seconds)
            {
                return $key === $this->timer ? false : parent::add($key, $value, $seconds);
            }

            public function get($key)
            {
                if ($key === $this->timer && $this->timerHidden) {
                    $this->timerHidden = false;
                    parent::put($key, $this->otherEnd, 45);

                    return null;
                }

                return parent::get($key);
            }
        };
        $limiter = new WindowedRateLimiter(new Repository($store));

        $this->assertSame(1, $limiter->hit(self::KEY, 60));
        $this->assertSame(1, (int) $limiter->attempts(self::KEY), 'the hit counts in the window attempts reads');
        $this->assertSame(1, (int) $this->cache->get(self::KEY.':'.$otherWindowEnd));
    }

    public function test_a_live_counter_expires_a_little_after_its_window(): void
    {
        $limiter = new WindowedRateLimiter($this->cache);
        $limiter->hit(self::KEY, 60);
        $counter = $this->counterKey();

        $this->travel(64)->seconds();
        $this->assertSame(1, (int) $this->cache->get($counter));
        $this->travel(2)->seconds();
        $this->assertNull($this->cache->get($counter));
    }

    /** The counter key of the current window, as WindowedRateLimiter names it. */
    private function counterKey(): string
    {
        return self::KEY.':'.$this->cache->get(self::KEY.':timer');
    }

    /** What a racing `FileStore::increment` leaves behind: the count, with no expiry. */
    private function loseExpiry(string $key, int $count): void
    {
        $this->cache->forever($key, $count);
    }
}
