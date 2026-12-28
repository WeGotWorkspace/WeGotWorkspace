<?php

declare(strict_types=1);

namespace Tests\Feature\Native;

use App\Services\Native\NativeDevices;
use App\Support\NativeTrafficBudget;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;
use Tests\Support\SimulatedNativeOffice;
use Tests\TestCase;

/**
 * Fifteen Macs with two accounts each behind one address stay within the 60 requests a
 * minute a shared host allows, as long as each keeps to the numbers the server announces.
 */
final class NativeOfficeTrafficTest extends TestCase
{
    private const HOST_LIMIT = 60;

    private SimulatedNativeOffice $office;

    protected function setUp(): void
    {
        parent::setUp();
        config(['wgw.traffic' => ['profile' => 'shared']]);
        Cache::flush();
        Carbon::setTestNow(Carbon::parse('2026-12-14T08:00:00Z'));
        $this->office = new SimulatedNativeOffice($this->app->make(NativeDevices::class), 15, 2, NativeTrafficBudget::forAddress(1, 1));
    }

    protected function tearDown(): void
    {
        Carbon::setTestNow();
        parent::tearDown();
    }

    public function test_the_whole_office_opening_at_once_for_the_first_time(): void
    {
        $this->office->wake(60);
        $this->office->run(900);

        $this->assertLessThanOrEqual(self::HOST_LIMIT, $this->office->busiestMinute());
    }

    /** Every loop waits longer than a minute, so each is counted once at most. */
    public function test_an_idle_office(): void
    {
        $since = $this->settled();
        $this->office->run(1800);

        $this->assertLessThanOrEqual($this->office->loopCount(), $this->office->busiestMinute($since));
    }

    public function test_an_office_where_some_or_all_people_work(): void
    {
        $since = $this->settled();
        $this->office->tier('active', 5);
        $this->office->run(900);
        $this->office->tier('active', 15);
        $this->office->run(900);

        $this->assertLessThanOrEqual($this->office->loopCount(), $this->office->busiestMinute($since));
    }

    public function test_one_change_rings_every_mac_and_arrives_everywhere(): void
    {
        $since = $this->settled();
        $version = $this->office->change();
        $this->office->run(600);

        $this->assertLessThanOrEqual(self::HOST_LIMIT, $this->office->busiestMinute($since));
        $this->assertCount($this->office->loopCount(), $this->office->synced);
        $this->assertSame([$version], array_values(array_unique($this->office->synced)));
    }

    public function test_the_morning_after_a_weekend_with_changes_waiting(): void
    {
        $this->settled();
        $this->office->sleep();
        Carbon::setTestNow(Carbon::now()->addHours(62));
        $since = $this->office->now();
        $version = $this->office->change();
        $this->office->wake(60);
        $this->office->run(900);

        $this->assertLessThanOrEqual(self::HOST_LIMIT, $this->office->busiestMinute($since));
        $this->assertCount($this->office->loopCount(), $this->office->synced);
        $this->assertSame([$version], array_values(array_unique($this->office->synced)));
    }

    /** Opens the office and lets it settle; returns the moment after it. */
    private function settled(): int
    {
        $this->office->wake(60);
        $this->office->run(900);

        return $this->office->now();
    }
}
