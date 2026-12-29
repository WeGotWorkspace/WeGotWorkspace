<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Http\RateLimiting\WgwApiRateLimiters;
use App\Services\Calendars\HostIpResolver;
use App\Services\Jmap\JmapCapabilities;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;
use Tests\Support\CalendarsTestFixtures;
use Tests\Support\FakeHostIpResolver;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Batching calendar writes into one JMAP request does not widen the REST write
 * budget (#3228): every subscription create or destroy, feed refresh,
 * invitation answer and dismissal after the first in a request costs one more
 * `wgw-api` hit, and a spent budget refuses the write before it fetches a feed
 * or mails an organizer.
 */
final class JmapCalendarWriteChargeTest extends WgwDatabaseTestCase
{
    use CalendarsTestFixtures;

    private const FEED_URL = 'https://feeds.example.test/holidays.ics';

    private string $token;

    protected function calendarFixtureUsersShareATeam(): bool
    {
        return false;
    }

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpCalendarsFixtures();
        $this->app->instance(HostIpResolver::class, (new FakeHostIpResolver)->map('feeds.example.test', ['93.184.216.34']));
        Http::preventStrayRequests();
        $this->token = $this->issueBearerTokenFor('bob');
    }

    protected function tearDown(): void
    {
        RateLimiter::clear($this->budgetKey());
        parent::tearDown();
    }

    public function test_a_spent_budget_refuses_the_second_subscription_before_fetching_it(): void
    {
        Http::fake([self::FEED_URL => Http::response($this->sampleIcs('Holiday', 'charge@example.test'), 200, ['Content-Type' => 'text/calendar'])]);
        $this->spendAllButTheRequestsOwnHit();

        $set = $this->jmap(JmapCapabilities::CALENDAR_SETTINGS, [['CalendarSubscription/set', ['accountId' => 'bob', 'create' => [
            'first' => ['url' => self::FEED_URL, 'name' => 'One'],
            'second' => ['url' => self::FEED_URL, 'name' => 'Two'],
        ]], 's']])->json('methodResponses.0.1');

        $this->assertArrayHasKey('first', $set['created']);
        $this->assertSame('rateLimit', $set['notCreated']['second']['type']);
        $this->assertGreaterThanOrEqual(1, $set['notCreated']['second']['retryAfter']);
        Http::assertSentCount(1);
    }

    public function test_the_budget_runs_across_refresh_answer_and_dismiss_calls_of_one_request(): void
    {
        Http::preventStrayRequests();
        $this->spendAllButTheRequestsOwnHit();

        $responses = $this->jmap(JmapCapabilities::CALENDAR_SETTINGS, [
            // The request's first write: an unknown id, refused on its own merits.
            ['CalendarSubscription/refresh', ['accountId' => 'bob', 'ids' => ['missing-1', 'missing-2']], 'r'],
            ['CalendarSchedulingNotification/respond', ['accountId' => 'bob', 'id' => 'missing', 'participationStatus' => 'accepted'], 'a'],
            ['CalendarSchedulingNotification/set', ['accountId' => 'bob', 'destroy' => ['missing']], 'd'],
        ], [JmapCapabilities::CALENDAR_INBOX])->json('methodResponses');

        $this->assertSame('notFound', $responses[0][1]['notRefreshed']['missing-1']['type']);
        $this->assertSame('rateLimit', $responses[0][1]['notRefreshed']['missing-2']['type']);
        $this->assertSame(['error', 'serverUnavailable'], [$responses[1][0], $responses[1][1]['type']]);
        $this->assertGreaterThanOrEqual(1, $responses[1][1]['retryAfter']);
        $this->assertSame('rateLimit', $responses[2][1]['notDestroyed']['missing']['type']);
        Http::assertNothingSent();
    }

    public function test_with_budget_left_every_write_in_the_request_runs(): void
    {
        RateLimiter::clear($this->budgetKey());

        $responses = $this->jmap(JmapCapabilities::CALENDAR_SETTINGS, [
            ['CalendarSubscription/refresh', ['accountId' => 'bob', 'ids' => ['missing-1', 'missing-2']], 'r'],
            ['CalendarSchedulingNotification/set', ['accountId' => 'bob', 'destroy' => ['missing']], 'd'],
        ], [JmapCapabilities::CALENDAR_INBOX])->json('methodResponses');

        $this->assertSame('notFound', $responses[0][1]['notRefreshed']['missing-2']['type']);
        $this->assertSame('notFound', $responses[1][1]['notDestroyed']['missing']['type']);
        // The request's own hit and two more writes.
        $this->assertSame(3, RateLimiter::attempts($this->budgetKey()));
    }

    private function budgetKey(): string
    {
        return md5(WgwApiRateLimiters::API.'user:bob');
    }

    /** The request itself spends the last hit; its first write rides on it. */
    private function spendAllButTheRequestsOwnHit(): void
    {
        RateLimiter::clear($this->budgetKey());
        for ($i = 1; $i < WgwApiRateLimiters::API_REQUESTS_PER_MINUTE; $i++) {
            RateLimiter::hit($this->budgetKey(), 60);
        }
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     * @param  list<string>  $more
     * @return TestResponse<Response>
     */
    private function jmap(string $capability, array $calls, array $more = []): TestResponse
    {
        return $this->withBearer($this->token)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, $capability, ...$more],
            'methodCalls' => $calls,
        ])->assertOk();
    }
}
