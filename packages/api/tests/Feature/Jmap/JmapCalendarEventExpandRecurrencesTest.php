<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Services\Jmap\JmapCapabilities;
use App\Services\VObject\VObjectPayloadGuard;
use Illuminate\Testing\TestResponse;
use Tests\Support\CalendarsTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * CalendarEvent/query with expandRecurrences (draft-ietf-jmap-calendars,
 * #3087): a recurring event comes back once per occurrence in the window,
 * under an id CalendarEvent/get can read.
 */
final class JmapCalendarEventExpandRecurrencesTest extends WgwDatabaseTestCase
{
    use CalendarsTestFixtures;

    private const WINDOW = ['after' => '2026-06-01T00:00:00Z', 'before' => '2026-07-01T00:00:00Z'];

    private string $seriesId;

    private string $singleId;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpCalendarsFixtures();

        // Mondays 8, 15, 22 and 29 June; the 15th moved to the afternoon.
        $this->seriesId = $this->seedEventViaPdo('bob', 'weekly-sync.ics', "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"
            ."BEGIN:VEVENT\r\nUID:weekly-sync\r\nSUMMARY:Weekly Sync\r\nDTSTART:20260608T090000Z\r\nDTEND:20260608T093000Z\r\nRRULE:FREQ=WEEKLY;COUNT=4\r\nEND:VEVENT\r\n"
            ."BEGIN:VEVENT\r\nUID:weekly-sync\r\nRECURRENCE-ID:20260615T090000Z\r\nSUMMARY:Weekly Sync (moved)\r\nDTSTART:20260615T140000Z\r\nDTEND:20260615T143000Z\r\nEND:VEVENT\r\n"
            ."END:VCALENDAR\r\n");
        $this->singleId = $this->seedEventViaPdo('bob', 'lunch.ics', "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"
            ."BEGIN:VEVENT\r\nUID:lunch\r\nSUMMARY:Lunch\r\nDTSTART:20260610T120000Z\r\nDTEND:20260610T130000Z\r\nEND:VEVENT\r\n"
            ."END:VCALENDAR\r\n");
    }

    public function test_a_recurring_event_comes_back_once_per_occurrence_in_the_window(): void
    {
        $result = $this->query(['expandRecurrences' => true]);

        $this->assertSame([
            $this->occurrence('2026-06-08T09:00:00Z'),
            $this->singleId,
            $this->occurrence('2026-06-15T09:00:00Z'),
            $this->occurrence('2026-06-22T09:00:00Z'),
            $this->occurrence('2026-06-29T09:00:00Z'),
        ], $result['ids']);
        $this->assertSame(5, $result['total']);
        $this->assertFalse($result['canCalculateChanges']);
    }

    public function test_without_expand_recurrences_the_series_comes_back_once(): void
    {
        $this->assertSame([$this->seriesId, $this->singleId], $this->query([])['ids']);
    }

    public function test_the_window_and_the_title_filter_apply_to_each_occurrence(): void
    {
        $ids = $this->query([
            'expandRecurrences' => true,
            'filter' => ['after' => '2026-06-14T00:00:00Z', 'before' => '2026-06-23T00:00:00Z', 'title' => 'moved'],
        ])['ids'];

        $this->assertSame([$this->occurrence('2026-06-15T09:00:00Z')], $ids);
    }

    public function test_get_reads_an_occurrence_id_and_reports_one_that_does_not_occur(): void
    {
        $moved = $this->occurrence('2026-06-15T09:00:00Z');
        $plain = $this->occurrence('2026-06-22T09:00:00Z');
        $never = $this->occurrence('2026-06-23T09:00:00Z');

        $result = $this->jmap([['CalendarEvent/get', ['accountId' => 'bob', 'ids' => [$moved, $plain, $never]], 'g']])
            ->assertOk()
            ->json('methodResponses.0.1');

        $this->assertSame([$never], $result['notFound']);
        [$first, $second] = $result['list'];
        $this->assertSame($moved, $first['id']);
        $this->assertSame('2026-06-15T09:00:00Z', $first['recurrenceId']);
        $this->assertSame('Weekly Sync (moved)', $first['title']);
        $this->assertSame('2026-06-15T14:00:00Z', $first['start']);
        $this->assertNull($first['recurrenceRules']);
        $this->assertSame($plain, $second['id']);
        $this->assertSame('Weekly Sync', $second['title']);
        $this->assertSame('2026-06-22T09:00:00Z', $second['start']);
    }

    public function test_an_occurrence_of_a_series_too_large_to_read_is_not_found(): void
    {
        // A series rewritten over the component guard through CalDAV after a
        // client fetched its occurrence ids.
        $overrides = [];
        for ($day = 1; $day <= VObjectPayloadGuard::MAX_ICALENDAR_COMPONENTS + 1; $day++) {
            $at = (new \DateTimeImmutable('2026-01-01T09:00:00Z'))->modify("+{$day} days")->format('Ymd\\THis\\Z');
            $overrides[] = "BEGIN:VEVENT\r\nUID:big\r\nRECURRENCE-ID:{$at}\r\nSUMMARY:Moved\r\nDTSTART:{$at}\r\nDURATION:PT1H\r\nEND:VEVENT";
        }
        $bigId = $this->seedEventViaPdo('bob', 'big.ics', "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"
            ."BEGIN:VEVENT\r\nUID:big\r\nSUMMARY:Daily\r\nDTSTART:20260101T090000Z\r\nDURATION:PT1H\r\nRRULE:FREQ=DAILY\r\nEND:VEVENT\r\n"
            .implode("\r\n", $overrides)."\r\nEND:VCALENDAR\r\n");
        $occurrence = $bigId.'/'.rawurlencode('2026-01-02T09:00:00Z');
        $plain = $this->occurrence('2026-06-22T09:00:00Z');

        $result = $this->jmap([['CalendarEvent/get', ['accountId' => 'bob', 'ids' => [$occurrence, $plain]], 'g']])
            ->assertOk()
            ->assertJsonPath('methodResponses.0.0', 'CalendarEvent/get')
            ->json('methodResponses.0.1');

        $this->assertSame([$occurrence], $result['notFound']);
        $this->assertSame([$plain], array_column($result['list'], 'id'));
    }

    public function test_an_expanded_window_may_not_be_longer_than_the_advertised_maximum(): void
    {
        $this->jmap([['CalendarEvent/query', [
            'accountId' => 'bob',
            'expandRecurrences' => true,
            'filter' => ['after' => '2026-01-01T00:00:00Z', 'before' => '2027-01-02T00:00:00Z'],
        ], 'q']])
            ->assertOk()
            ->assertJsonPath('methodResponses.0.0', 'error')
            ->assertJsonPath('methodResponses.0.1.type', 'invalidArguments');

        $this->assertCount(4, $this->query([
            'expandRecurrences' => true,
            'filter' => ['after' => '2026-01-01T00:00:00Z', 'before' => '2027-01-01T00:00:00Z', 'title' => 'sync'],
        ])['ids']);
    }

    public function test_expand_recurrences_needs_a_window_and_a_boolean(): void
    {
        foreach ([
            ['expandRecurrences' => true, 'filter' => ['inCalendars' => ['default']]],
            ['expandRecurrences' => 'yes'],
        ] as $args) {
            $this->jmap([['CalendarEvent/query', ['accountId' => 'bob', 'filter' => self::WINDOW, ...$args], 'q']])
                ->assertOk()
                ->assertJsonPath('methodResponses.0.0', 'error')
                ->assertJsonPath('methodResponses.0.1.type', 'invalidArguments');
        }
    }

    private function occurrence(string $recurrenceId): string
    {
        return $this->seriesId.'/'.rawurlencode($recurrenceId);
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function query(array $args): array
    {
        return $this->jmap([['CalendarEvent/query', ['accountId' => 'bob', 'filter' => self::WINDOW, ...$args], 'q']])
            ->assertOk()
            ->assertJsonPath('methodResponses.0.0', 'CalendarEvent/query')
            ->json('methodResponses.0.1');
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $methodCalls
     */
    private function jmap(array $methodCalls): TestResponse
    {
        return $this->withBearer($this->userBearerToken())->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::CALENDARS],
            'methodCalls' => $methodCalls,
        ]);
    }
}
