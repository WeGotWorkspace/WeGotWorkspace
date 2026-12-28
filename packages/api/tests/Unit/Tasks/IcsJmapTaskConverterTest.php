<?php

declare(strict_types=1);

namespace Tests\Unit\Tasks;

use App\Services\Tasks\Conversion\IcsJmapTaskConverter;
use App\Services\Tasks\Conversion\IcsToJmapTaskConverter;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

final class IcsJmapTaskConverterTest extends TestCase
{
    private IcsJmapTaskConverter $converter;

    private IcsToJmapTaskConverter $reader;

    private string $fixturesDir;

    protected function setUp(): void
    {
        parent::setUp();
        $this->converter = new IcsJmapTaskConverter;
        $this->reader = new IcsToJmapTaskConverter;
        $this->fixturesDir = dirname(__DIR__, 2).'/fixtures/Tasks';
    }

    /**
     * @return array<string, array{0: string}>
     */
    public static function goldenFixtureProvider(): array
    {
        $fixtures = [];
        foreach (glob(dirname(__DIR__, 2).'/fixtures/Tasks/*.ics') ?: [] as $path) {
            $name = basename($path, '.ics');
            if ($name === 'multi-vtodo') {
                continue;
            }
            $jsonPath = dirname($path).'/'.$name.'.json';
            if (is_file($jsonPath)) {
                $fixtures[$name] = [$name];
            }
        }

        return $fixtures;
    }

    #[DataProvider('goldenFixtureProvider')]
    public function test_ics_to_jmap_matches_golden_fixture(string $fixture): void
    {
        $ics = str_replace("\n", "\r\n", (string) file_get_contents("{$this->fixturesDir}/{$fixture}.ics"));
        $expected = json_decode((string) file_get_contents("{$this->fixturesDir}/{$fixture}.json"), true);

        $tasks = $this->reader->tasksFromIcs($ics);
        $this->assertCount(1, $tasks);
        $this->assertSame($expected, $tasks[0]);
    }

    public function test_multi_vtodo_splits_into_multiple_tasks(): void
    {
        $ics = str_replace("\n", "\r\n", (string) file_get_contents("{$this->fixturesDir}/multi-vtodo.ics"));
        $tasks = $this->reader->tasksFromIcs($ics);

        $this->assertCount(2, $tasks);
        $this->assertSame('Task A', $tasks[0]['title']);
        $this->assertSame('needs-action', $tasks[0]['workflowStatus']);
        $this->assertSame('Task B', $tasks[1]['title']);
        $this->assertSame('in-process', $tasks[1]['workflowStatus']);
        $this->assertSame(50, $tasks[1]['progress']);
    }

    public function test_round_trip_preserves_core_fields(): void
    {
        $ics = str_replace("\n", "\r\n", (string) file_get_contents("{$this->fixturesDir}/simple-todo.ics"));
        $tasks = $this->reader->tasksFromIcs($ics);
        $this->assertCount(1, $tasks);

        $roundTrip = $this->converter->tasksFromIcs($this->converter->icsFromTask($tasks[0]));
        $this->assertCount(1, $roundTrip);
        $this->assertSame($tasks[0]['uid'], $roundTrip[0]['uid']);
        $this->assertSame($tasks[0]['title'], $roundTrip[0]['title']);
        $this->assertSame($tasks[0]['due'], $roundTrip[0]['due']);
        $this->assertSame($tasks[0]['workflowStatus'], $roundTrip[0]['workflowStatus']);
    }

    public function test_several_categories_are_written_as_separate_values_and_read_back_as_tags(): void
    {
        $ics = str_replace("\n", "\r\n", (string) file_get_contents("{$this->fixturesDir}/simple-todo.ics"));
        $task = [...$this->reader->tasksFromIcs($ics)[0], 'categories' => ['client-a', 'waiting', 'Work Stuff']];

        $out = $this->converter->icsFromTask($task);

        $this->assertStringContainsString('CATEGORIES:client-a,waiting,Work Stuff', $out);
        $this->assertStringNotContainsString('\\,', $out);
        $this->assertSame(['client-a', 'waiting', 'Work Stuff'], $this->reader->tasksFromIcs($out)[0]['categories']);
    }

    public function test_sort_order_is_the_apple_sort_order_property_and_survives_a_round_trip(): void
    {
        $ics = str_replace("\n", "\r\n", (string) file_get_contents("{$this->fixturesDir}/simple-todo.ics"));
        $withOrder = str_replace('END:VTODO', "X-APPLE-SORT-ORDER:2048\nEND:VTODO", str_replace("\r\n", "\n", $ics));
        $tasks = $this->reader->tasksFromIcs(str_replace("\n", "\r\n", $withOrder));

        $this->assertSame(2048, $tasks[0]['sortOrder']);
        // The place has its own field, so it is not also an unmapped property.
        $this->assertArrayNotHasKey('X-APPLE-SORT-ORDER', $tasks[0]['icsProps'] ?? []);

        $out = $this->converter->icsFromTask([...$tasks[0], 'sortOrder' => 3072]);
        $this->assertSame(1, substr_count($out, 'X-APPLE-SORT-ORDER:3072'));
        $this->assertSame(3072, $this->reader->tasksFromIcs($out)[0]['sortOrder']);
    }

    public function test_no_or_zero_sort_order_writes_no_property_and_junk_reads_as_none(): void
    {
        $task = ['@type' => 'Task', 'uid' => 'urn:uuid:no-order', 'title' => 'Plain', 'sortOrder' => 0, 'isDraft' => false];
        $this->assertStringNotContainsString('X-APPLE-SORT-ORDER', $this->converter->icsFromTask($task));

        $ics = $this->converter->icsFromTask($task);
        $junk = str_replace('END:VTODO', "X-APPLE-SORT-ORDER:abc\r\nEND:VTODO", $ics);
        $this->assertSame(0, $this->reader->tasksFromIcs($junk)[0]['sortOrder']);
    }

    public function test_workflow_status_mapping(): void
    {
        $ics = str_replace("\n", "\r\n", (string) file_get_contents("{$this->fixturesDir}/completed-todo.ics"));
        $tasks = $this->reader->tasksFromIcs($ics);

        $this->assertSame('completed', $tasks[0]['workflowStatus']);
        $this->assertSame(100, $tasks[0]['progress']);
        $this->assertSame('2026-06-10T12:00:00Z', $tasks[0]['completed']);
    }

    public function test_recurring_task_preserves_rrule_and_exdate(): void
    {
        $ics = str_replace("\n", "\r\n", (string) file_get_contents("{$this->fixturesDir}/recurring-todo.ics"));
        $tasks = $this->reader->tasksFromIcs($ics);

        $this->assertCount(1, $tasks);
        $this->assertSame('daily', $tasks[0]['recurrenceRules'][0]['frequency']);
        $this->assertSame(5, $tasks[0]['recurrenceRules'][0]['count']);
        $this->assertSame(['2026-06-03T09:00:00'], $tasks[0]['excludedRecurrenceDates']);

        $roundTrip = $this->converter->tasksFromIcs($this->converter->icsFromTask($tasks[0]));
        $this->assertSame('daily', $roundTrip[0]['recurrenceRules'][0]['frequency']);
        $this->assertSame(['2026-06-03T09:00:00'], $roundTrip[0]['excludedRecurrenceDates']);
    }

    /** #3145: tasks send RFC 8984 rules, like events; the old form stays one release. */
    public function test_recurrence_rules_use_the_rfc_8984_form_with_a_legacy_copy(): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:r1\r\nSUMMARY:Review\r\nDUE:20260602T100000\r\n"
            ."RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=MO,-1FR;BYHOUR=9\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";

        $task = $this->reader->tasksFromIcs($ics)[0];

        $this->assertSame([[
            '@type' => 'RecurrenceRule',
            'frequency' => 'yearly',
            'byDay' => [
                ['@type' => 'NDay', 'day' => 'mo'],
                ['@type' => 'NDay', 'day' => 'fr', 'nthOfPeriod' => -1],
            ],
            'byMonth' => ['3'],
            'byHour' => [9],
        ]], $task['recurrenceRules']);
        $this->assertSame([[
            '@type' => 'RecurrenceRule',
            'frequency' => 'yearly',
            'byDay' => ['MO', '-1FR'],
            'byMonth' => [3],
        ]], $task['recurrenceRulesLegacy']);
    }

    /** #3145: a rule written in either form is stored the same way. */
    public function test_recurrence_rules_in_either_form_write_the_same_rrule(): void
    {
        $base = ['@type' => 'Task', 'uid' => 'r2', 'title' => 'Review', 'due' => '2026-06-02T10:00:00'];
        $legacy = $this->converter->icsFromTask($base + ['recurrenceRules' => [[
            '@type' => 'RecurrenceRule', 'frequency' => 'yearly', 'byDay' => ['MO', '-1FR'], 'byMonth' => [3],
        ]]]);
        $rfc = $this->converter->icsFromTask($base + ['recurrenceRules' => [[
            '@type' => 'RecurrenceRule', 'frequency' => 'yearly',
            'byDay' => [['@type' => 'NDay', 'day' => 'mo'], ['@type' => 'NDay', 'day' => 'fr', 'nthOfPeriod' => -1]],
            'byMonth' => ['3'],
        ]]]);

        $this->assertStringContainsString("RRULE:FREQ=YEARLY;BYDAY=MO,-1FR;BYMONTH=3\r\n", $legacy);
        $this->assertStringContainsString("RRULE:FREQ=YEARLY;BYDAY=MO,-1FR;BYMONTH=3\r\n", $rfc);
    }

    public function test_recurrence_override_from_recurrence_id(): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:series-1\r\nSUMMARY:Weekly review\r\nDUE:20260602T100000\r\nRRULE:FREQ=WEEKLY\r\nEND:VTODO\r\nBEGIN:VTODO\r\nUID:series-1\r\nRECURRENCE-ID:20260609T100000\r\nSUMMARY:Weekly review (moved)\r\nDUE:20260609T140000\r\nSTATUS:NEEDS-ACTION\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";

        $tasks = $this->reader->tasksFromIcs($ics);
        $this->assertCount(1, $tasks);
        $this->assertSame('Weekly review', $tasks[0]['title']);
        $this->assertSame('weekly', $tasks[0]['recurrenceRules'][0]['frequency']);
        $this->assertSame('Weekly review (moved)', $tasks[0]['recurrenceOverrides']['2026-06-09T10:00:00']['title']);
        $this->assertSame('2026-06-09T14:00:00', $tasks[0]['recurrenceOverrides']['2026-06-09T10:00:00']['due']);
    }

    public function test_valarm_maps_to_jmap_alerts(): void
    {
        $ics = str_replace("\n", "\r\n", (string) file_get_contents("{$this->fixturesDir}/todo-with-alarm.ics"));
        $expected = json_decode((string) file_get_contents("{$this->fixturesDir}/todo-with-alarm.json"), true);

        $tasks = $this->reader->tasksFromIcs($ics);
        $this->assertCount(1, $tasks);
        $this->assertSame($expected['alerts'], $tasks[0]['alerts']);
    }

    public function test_alert_round_trip_writes_valarm(): void
    {
        $task = [
            '@type' => 'Task',
            'uid' => 'urn:uuid:alert-roundtrip',
            'title' => 'Reminder task',
            'due' => '2026-06-15T17:00:00',
            'isDraft' => false,
            'sortOrder' => 0,
            'alerts' => [
                'a1' => [
                    '@type' => 'Alert',
                    'trigger' => [
                        '@type' => 'OffsetTrigger',
                        'offset' => '-PT30M',
                        'relativeTo' => 'end',
                    ],
                ],
            ],
        ];

        $ics = $this->converter->icsFromTask($task);
        $this->assertStringContainsString('BEGIN:VALARM', $ics);
        $this->assertStringContainsString('TRIGGER;RELATED=END:-PT30M', $ics);

        $roundTrip = $this->reader->tasksFromIcs($ics);
        $this->assertSame('-PT30M', $roundTrip[0]['alerts']['alert1']['trigger']['offset']);
        $this->assertSame('end', $roundTrip[0]['alerts']['alert1']['trigger']['relativeTo']);
    }

    public function test_all_day_due_preserves_value_date(): void
    {
        $ics = str_replace("\n", "\r\n", (string) file_get_contents("{$this->fixturesDir}/all-day-todo.ics"));
        $expected = json_decode((string) file_get_contents("{$this->fixturesDir}/all-day-todo.json"), true);

        $tasks = $this->reader->tasksFromIcs($ics);
        $this->assertSame($expected, $tasks[0]);

        $roundTripIcs = $this->converter->icsFromTask($tasks[0]);
        $this->assertStringContainsString('DUE;VALUE=DATE:20260620', $roundTripIcs);

        $roundTrip = $this->reader->tasksFromIcs($roundTripIcs);
        $this->assertTrue($roundTrip[0]['showWithoutTime']);
        $this->assertSame('2026-06-20', $roundTrip[0]['due']);
    }

    public function test_tzid_round_trip_on_start_and_due(): void
    {
        $ics = str_replace("\n", "\r\n", (string) file_get_contents("{$this->fixturesDir}/tzid-todo.ics"));
        $expected = json_decode((string) file_get_contents("{$this->fixturesDir}/tzid-todo.json"), true);

        $tasks = $this->reader->tasksFromIcs($ics);
        $this->assertSame($expected, $tasks[0]);

        $roundTripIcs = $this->converter->icsFromTask($tasks[0]);
        $this->assertStringContainsString('TZID=Europe/Amsterdam', $roundTripIcs);
        $this->assertStringContainsString('BEGIN:VTIMEZONE', $roundTripIcs);
        $this->assertStringContainsString('TZID:Europe/Amsterdam', $roundTripIcs);

        $roundTrip = $this->reader->tasksFromIcs($roundTripIcs);
        $this->assertSame('Europe/Amsterdam', $roundTrip[0]['timeZone']);
    }

    public function test_utc_due_beside_a_floating_start_keeps_the_start_floating(): void
    {
        $ics = $this->vtodo("DTSTART:20260610T090000\r\nDUE:20260611T170000Z");

        $task = $this->reader->tasksFromIcs($ics)[0];
        $this->assertArrayNotHasKey('timeZone', $task);
        $this->assertSame('2026-06-10T09:00:00', $task['start']);
        $this->assertSame('2026-06-11T17:00:00Z', $task['due']);

        $roundTripIcs = $this->converter->icsFromTask($task);
        $this->assertStringContainsString("DTSTART:20260610T090000\r\n", $roundTripIcs);
        $this->assertStringContainsString("DUE:20260611T170000Z\r\n", $roundTripIcs);
    }

    public function test_utc_start_and_due_read_as_the_utc_zone(): void
    {
        $ics = $this->vtodo("DTSTART:20260610T090000Z\r\nDUE:20260611T170000Z");

        $task = $this->reader->tasksFromIcs($ics)[0];
        $this->assertSame('UTC', $task['timeZone']);
        $this->assertSame('2026-06-10T09:00:00', $task['start']);
        $this->assertSame('2026-06-11T17:00:00', $task['due']);
    }

    private function vtodo(string $times): string
    {
        return "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//test//EN\r\nBEGIN:VTODO\r\n"
            ."UID:utc-mix\r\nDTSTAMP:20260601T000000Z\r\nSUMMARY:Mixed\r\n{$times}\r\n"
            ."END:VTODO\r\nEND:VCALENDAR\r\n";
    }

    public function test_ics_props_survives_round_trip(): void
    {
        $ics = str_replace("\n", "\r\n", (string) file_get_contents("{$this->fixturesDir}/ics-props-todo.ics"));
        $expected = json_decode((string) file_get_contents("{$this->fixturesDir}/ics-props-todo.json"), true);

        $tasks = $this->reader->tasksFromIcs($ics);
        $this->assertSame($expected, $tasks[0]);

        $roundTrip = $this->reader->tasksFromIcs($this->converter->icsFromTask($tasks[0]));
        $this->assertSame(['X-CUSTOM-PROP' => 'preserved-value'], $roundTrip[0]['icsProps']);
    }

    public function test_participants_round_trip(): void
    {
        $ics = str_replace("\n", "\r\n", (string) file_get_contents("{$this->fixturesDir}/participants-todo.ics"));
        $expected = json_decode((string) file_get_contents("{$this->fixturesDir}/participants-todo.json"), true);

        $tasks = $this->reader->tasksFromIcs($ics);
        $this->assertSame($expected['participants'], $tasks[0]['participants']);

        $roundTripIcs = $this->converter->icsFromTask($tasks[0]);
        $this->assertStringContainsString('ORGANIZER;CN=Alice:mailto:alice@example.com', $roundTripIcs);
        $this->assertStringContainsString('ATTENDEE;CN=Bob;PARTSTAT=ACCEPTED:mailto:bob@example.com', $roundTripIcs);

        $roundTrip = $this->reader->tasksFromIcs($roundTripIcs);
        $this->assertSame('Alice', $roundTrip[0]['participants']['org']['name']);
        $this->assertSame('accepted', $roundTrip[0]['participants']['e:bob@example.com']['participationStatus']);
    }

    public function test_priority_round_trip_preserves_ical_values(): void
    {
        $task = [
            '@type' => 'Task',
            'uid' => 'urn:uuid:priority-roundtrip',
            'title' => 'Priority task',
            'due' => '2026-06-15T17:00:00',
            'priority' => 1,
            'isDraft' => false,
            'sortOrder' => 0,
        ];

        $ics = $this->converter->icsFromTask($task);
        $this->assertStringContainsString('PRIORITY:1', $ics);

        $roundTrip = $this->reader->tasksFromIcs($ics);
        $this->assertSame(1, $roundTrip[0]['priority']);
    }

    public function test_read_ical_priority_maps_to_same_rest_value(): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:urn:uuid:prio-medium\r\nSUMMARY:Medium\r\nPRIORITY:5\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        $tasks = $this->reader->tasksFromIcs($ics);

        $this->assertSame(5, $tasks[0]['priority']);
    }

    public function test_completed_always_normalized_to_utc_z(): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:completed-tz\r\nSUMMARY:Done\r\nCOMPLETED:20260610T120000\r\nSTATUS:COMPLETED\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";

        $tasks = $this->reader->tasksFromIcs($ics);
        $this->assertSame('2026-06-10T12:00:00Z', $tasks[0]['completed']);

        $roundTripIcs = $this->converter->icsFromTask($tasks[0]);
        $this->assertStringContainsString('COMPLETED:20260610T120000Z', $roundTripIcs);
    }

    public function test_unparsed_sort_order_survives_a_round_trip(): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:sort-neg\r\nSUMMARY:Odd order\r\nX-APPLE-SORT-ORDER:-3\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";

        $tasks = $this->reader->tasksFromIcs($ics);
        $this->assertSame(0, $tasks[0]['sortOrder']);
        $tasks[0]['title'] = 'Renamed';

        $roundTripIcs = $this->converter->icsFromTask($tasks[0]);
        $this->assertSame(1, substr_count($roundTripIcs, 'X-APPLE-SORT-ORDER:-3'));
    }

    public function test_parsed_sort_order_is_written_once(): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:sort-ok\r\nSUMMARY:Placed\r\nX-APPLE-SORT-ORDER:2048\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";

        $tasks = $this->reader->tasksFromIcs($ics);
        $roundTripIcs = $this->converter->icsFromTask($tasks[0]);
        $this->assertSame(1, substr_count($roundTripIcs, 'X-APPLE-SORT-ORDER'));
    }
}
