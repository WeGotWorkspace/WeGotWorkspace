<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Models\Principal;
use App\Services\Calendars\Availability\AvailabilitySettings;
use App\Services\Jmap\Push\JmapPushStateResolver;
use App\Services\Projects\ProjectRegistry;
use App\Services\Teams\TeamColleagues;
use Illuminate\Support\Facades\DB;
use Tests\Support\AvailabilityTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Harness for #2520: one push request with every type, with and without `TeamAvailability`, for
 * 50 colleagues x 3 calendars. Prints the median time and the query count, and fails above the
 * 25 ms budget of Epic #2284. Timing depends on the machine, so it runs only on request:
 * `WGW_PUSH_BENCH=1 vendor/bin/phpunit tests/Feature/Jmap/JmapPushTeamAvailabilityBenchTest.php`.
 */
final class JmapPushTeamAvailabilityBenchTest extends WgwDatabaseTestCase
{
    use AvailabilityTestFixtures;

    private const RUNS = 15;

    private const BUDGET_MS = 25.0;

    protected function setUp(): void
    {
        parent::setUp();
        if (getenv('WGW_PUSH_BENCH') !== '1') {
            $this->markTestSkipped('Set WGW_PUSH_BENCH=1 to run the push benchmark.');
        }
        $this->setUpAvailabilityFixtures();
    }

    protected function tearDown(): void
    {
        $this->tearDownAvailabilityFixtures();
        parent::tearDown();
    }

    public function test_every_type_stays_inside_the_budget_with_fifty_colleagues(): void
    {
        $team = Principal::query()->where('uri', 'principals/groups/eng')->first();
        $this->assertNotNull($team);
        for ($i = 0; $i < 50; $i++) {
            $username = 'mate'.$i;
            $this->seedWgwUser($username, displayName: 'Mate '.$i);
            $member = Principal::forUsername($username);
            $this->assertNotNull($member);
            $this->addPrincipalToGroup($team, $member);
            $this->seedDefaultCalendarFor($username);
            $this->seedNamedCalendarFor($username, 'two', 'Two');
            $this->seedNamedCalendarFor($username, 'three', 'Three');
            app(AvailabilitySettings::class)->setEnabled($username, true);
        }

        $resolver = app(JmapPushStateResolver::class);
        $all = $resolver->enabledTypes(null, $username);
        $without = array_values(array_filter($all, static fn (string $type): bool => $type !== 'TeamAvailability'));
        $this->assertContains('TeamAvailability', $all);

        $before = $this->measure($resolver, 'carol', $without);
        $after = $this->measure($resolver, 'carol', $all);
        fwrite(STDERR, sprintf(
            "\nPUSH BENCH (50 colleagues x 3 calendars, median of %d)\n  all types without TeamAvailability: %.2f ms, %d queries\n  all types with TeamAvailability:    %.2f ms, %d queries\n",
            self::RUNS,
            $before['ms'],
            $before['queries'],
            $after['ms'],
            $after['queries'],
        ));
        $this->assertLessThanOrEqual(self::BUDGET_MS, $after['ms']);
    }

    /**
     * @param  list<string>  $types
     * @return array{ms: float, queries: int}
     */
    private function measure(JmapPushStateResolver $resolver, string $username, array $types): array
    {
        $times = [];
        $queries = 0;
        for ($run = 0; $run < self::RUNS; $run++) {
            app(TeamColleagues::class)->forgetRequestState();
            app(ProjectRegistry::class)->forget();
            DB::connection('wgw')->flushQueryLog();
            DB::connection('wgw')->enableQueryLog();
            $started = hrtime(true);
            $resolver->resolve($username, $types);
            $times[] = (hrtime(true) - $started) / 1e6;
            $queries = count(DB::connection('wgw')->getQueryLog());
            DB::connection('wgw')->disableQueryLog();
        }
        sort($times);

        return ['ms' => $times[intdiv(self::RUNS, 2)], 'queries' => $queries];
    }
}
