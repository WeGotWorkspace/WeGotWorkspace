<?php

declare(strict_types=1);

namespace Tests\Unit\Tasks;

use App\Exceptions\ApiHttpException;
use App\Models\CalendarObject;
use App\Services\Tasks\Conversion\ConversionSupport;
use App\Services\Tasks\Conversion\IcsJmapTaskConverter;
use App\Services\Tasks\JmapTaskMapper;
use App\Services\Tasks\TaskMapper;
use App\Services\VObject\ICalendarInPlacePatcher;
use Tests\TestCase;

/**
 * The -07 Task wire shape (#3170 chunk A). Each write case replays
 * TaskRepository::patch with the REST payload the JMAP shape turns into, so
 * the RT-T* round-trip guarantees of TaskRoundTripLossTest hold over JMAP too.
 */
final class JmapTaskMapperTest extends TestCase
{
    private IcsJmapTaskConverter $converter;

    protected function setUp(): void
    {
        parent::setUp();
        $this->converter = new IcsJmapTaskConverter;
    }

    public function test_read_shape_uses_the_draft_07_names(): void
    {
        $task = $this->read("STATUS:IN-PROCESS\r\nPERCENT-COMPLETE:40\r\nCATEGORIES:home,errands\r\n"
            ."X-APPLE-SORT-ORDER:7\r\nX-UNKNOWN:kept\r\n");

        $this->assertSame(['inbox' => true], $task['taskListIds']);
        $this->assertSame('in-process', $task['progress']);
        $this->assertSame(40, $task['percentComplete']);
        $this->assertSame(['home' => true, 'errands' => true], $task['keywords']);
        $this->assertSame(7, $task['sortOrder']);
        $this->assertFalse($task['useDefaultAlerts']);
        foreach (['taskListId', 'workflowStatus', 'categories', 'etag', 'icsProps'] as $restOnly) {
            $this->assertArrayNotHasKey($restOnly, $task);
        }
    }

    public function test_read_defaults_progress_and_leaves_empty_keywords_null(): void
    {
        $task = $this->read('');

        $this->assertSame('needs-action', $task['progress']);
        $this->assertNull($task['percentComplete']);
        $this->assertNull($task['keywords']);
    }

    public function test_the_mapper_wraps_the_rest_mapper_and_drops_the_etag(): void
    {
        $object = new CalendarObject;
        $object->forceFill([
            'calendardata' => $this->todo("STATUS:COMPLETED\r\n"),
            'uri' => 't1.ics',
            'calendarid' => 1,
            'etag' => 'abc',
            'lastmodified' => 1_767_225_600,
        ]);
        $rest = app(TaskMapper::class)->toTask($object, 'inbox');
        $jmap = app(JmapTaskMapper::class)->toTask($object, 'inbox');

        $this->assertNotNull($rest);
        $this->assertSame(JmapTaskMapper::fromRest($rest), $jmap);
        $this->assertArrayHasKey('etag', $rest);
        $this->assertSame('completed', $jmap['progress'] ?? null);
        $this->assertSame([JmapTaskMapper::fromRest($rest)], app(JmapTaskMapper::class)->toTasks($object, 'inbox'));
    }

    /** RT-T7 / conformance B6: the JMAP shape writes STATUS and PERCENT-COMPLETE under the RFC 8984 names. */
    public function test_rt_t7_progress_and_percent_complete_write_status_and_percent(): void
    {
        $out = $this->patchJmap($this->todo(''), ['progress' => 'in-process', 'percentComplete' => 60]);

        $this->assertStringContainsString("STATUS:IN-PROCESS\r\n", $out);
        $this->assertStringContainsString("PERCENT-COMPLETE:60\r\n", $out);
    }

    public function test_failed_is_stored_as_cancelled(): void
    {
        $this->assertStringContainsString("STATUS:CANCELLED\r\n", $this->patchJmap($this->todo(''), ['progress' => 'failed']));
    }

    public function test_pending_and_rest_only_fields_are_refused(): void
    {
        try {
            JmapTaskMapper::toRestPayload([
                'progress' => 'pending',
                'workflowStatus' => 'completed',
                'categories' => ['a'],
                'percentComplete' => 101,
            ]);
            $this->fail('Expected invalidProperties.');
        } catch (ApiHttpException $e) {
            $this->assertSame('invalidProperties', $e->errorCode());
            $this->assertEqualsCanonicalizing(
                ['progress', 'workflowStatus', 'categories', 'percentComplete'],
                $e->invalidProperties(),
            );
        }
    }

    /** #3145: JMAP reads RFC 8984 rules only; the REST legacy copy is not sent or taken. */
    public function test_recurrence_rules_read_in_the_rfc_8984_form_only(): void
    {
        $task = $this->read("RRULE:FREQ=MONTHLY;BYDAY=-1FR;BYMONTH=3\r\n");

        $this->assertSame([['@type' => 'NDay', 'day' => 'fr', 'nthOfPeriod' => -1]], $task['recurrenceRules'][0]['byDay']);
        $this->assertSame(['3'], $task['recurrenceRules'][0]['byMonth']);
        $this->assertArrayNotHasKey('recurrenceRulesLegacy', $task);

        try {
            JmapTaskMapper::toRestPayload(['recurrenceRulesLegacy' => []]);
            $this->fail('Expected invalidProperties.');
        } catch (ApiHttpException $e) {
            $this->assertSame(['recurrenceRulesLegacy'], $e->invalidProperties());
        }
    }

    public function test_keywords_must_be_a_set_of_true_values(): void
    {
        foreach ([['a', 'b'], ['a' => false], 'a', ['' => true]] as $bad) {
            try {
                JmapTaskMapper::toRestPayload(['keywords' => $bad]);
                $this->fail('Expected invalidProperties for '.json_encode($bad));
            } catch (ApiHttpException $e) {
                $this->assertSame(['keywords'], $e->invalidProperties());
            }
        }
    }

    public function test_use_default_alerts_true_is_refused_and_false_is_dropped(): void
    {
        $this->assertSame([], JmapTaskMapper::toRestPayload(['useDefaultAlerts' => false]));

        $this->expectException(ApiHttpException::class);
        JmapTaskMapper::toRestPayload(['useDefaultAlerts' => true]);
    }

    /** Shared tags: keywords write CATEGORIES, so CalDAV clients see the same tags. */
    public function test_keywords_write_categories_and_null_clears_them(): void
    {
        $out = $this->patchJmap($this->todo("CATEGORIES:old\r\n"), ['keywords' => ['home' => true, 'work' => true]]);
        $this->assertStringContainsString("CATEGORIES:home,work\r\n", $out);
        $this->assertStringNotContainsString('old', $out);

        $this->assertStringNotContainsString('CATEGORIES', $this->patchJmap($this->todo("CATEGORIES:old\r\n"), ['keywords' => null]));
    }

    public function test_sort_order_writes_the_apple_sort_order(): void
    {
        $this->assertStringContainsString("X-APPLE-SORT-ORDER:42\r\n", $this->patchJmap($this->todo(''), ['sortOrder' => 42]));
    }

    /** RT-T1: subtask links keep their RELTYPE through a JMAP edit. */
    public function test_rt_t1_related_to_survives_a_jmap_edit(): void
    {
        $out = $this->patchJmap($this->todo("RELATED-TO;RELTYPE=CHILD:c1\r\nRELATED-TO;RELTYPE=PARENT:p0\r\n"), ['progress' => 'completed']);

        $this->assertStringContainsString("RELATED-TO;RELTYPE=CHILD:c1\r\n", $out);
        $this->assertStringContainsString("RELATED-TO;RELTYPE=PARENT:p0\r\n", $out);
    }

    /** RT-T2: SEQUENCE survives a JMAP edit. */
    public function test_rt_t2_sequence_survives_a_jmap_edit(): void
    {
        $this->assertStringContainsString("SEQUENCE:3\r\n", $this->patchJmap($this->todo("SEQUENCE:3\r\n"), ['keywords' => ['x' => true]]));
    }

    /** RT-T3 / RT-T4: an override keeps VALUE=DATE and its own X-props; the master's RDATE is not copied. */
    public function test_rt_t3_t4_override_survives_a_jmap_edit(): void
    {
        $out = $this->patchJmap($this->todo(
            "RRULE:FREQ=MONTHLY;COUNT=3\r\nRDATE;VALUE=DATE:20260901\r\n",
            "BEGIN:VTODO\r\nUID:t1\r\nDTSTAMP:20260101T000000Z\r\nRECURRENCE-ID;VALUE=DATE:20260720\r\n"
            ."SUMMARY:Parent\r\nDUE;VALUE=DATE:20260721\r\nX-OVR:1\r\nEND:VTODO\r\n",
        ), ['percentComplete' => 10]);

        $this->assertStringContainsString("RECURRENCE-ID;VALUE=DATE:20260720\r\n", $out);
        $this->assertStringContainsString("X-OVR:1\r\n", $out);
        $this->assertSame(1, substr_count($out, 'RDATE'));
    }

    /** RT-T5: participant parameters survive a JMAP edit and CN is not invented. */
    public function test_rt_t5_participant_parameters_survive_a_jmap_edit(): void
    {
        $out = $this->patchJmap($this->todo(
            "ORGANIZER;SCHEDULE-AGENT=CLIENT:mailto:org@ex.com\r\n"
            ."ATTENDEE;CN=Bob;ROLE=OPT-PARTICIPANT;RSVP=TRUE;CUTYPE=GROUP;PARTSTAT=NEEDS-ACTION:mailto:bob@ex.com\r\n"
        ), ['progress' => 'in-process']);

        foreach (['SCHEDULE-AGENT=CLIENT', 'ROLE=OPT-PARTICIPANT', 'RSVP=TRUE', 'CUTYPE=GROUP'] as $kept) {
            $this->assertStringContainsString($kept, $out);
        }
        $this->assertStringNotContainsString('CN=org@ex.com', $out);
    }

    /** RT-T6: a DISPLAY alarm keeps DESCRIPTION and UID through a JMAP edit. */
    public function test_rt_t6_display_alarm_survives_a_jmap_edit(): void
    {
        $out = $this->patchJmap($this->todo(
            "BEGIN:VALARM\r\nUID:al1\r\nACTION:DISPLAY\r\nTRIGGER;RELATED=END:-PT1H\r\nDESCRIPTION:Due soon\r\nEND:VALARM\r\n"
        ), ['progress' => 'completed']);

        $this->assertStringContainsString("DESCRIPTION:Due soon\r\n", $out);
        $this->assertStringContainsString("UID:al1\r\n", $out);
    }

    /** A Task read over JMAP and written back unchanged leaves the stored ICS as it was. */
    public function test_an_unchanged_jmap_task_writes_back_the_same_ics(): void
    {
        $ics = $this->todo("STATUS:IN-PROCESS\r\nPERCENT-COMPLETE:40\r\nCATEGORIES:a,b\r\nX-APPLE-SORT-ORDER:3\r\n"
            ."SEQUENCE:2\r\nRELATED-TO;RELTYPE=PARENT:p0\r\nX-KEEP:1\r\n");
        $jmap = $this->read($ics);
        unset($jmap['id'], $jmap['taskListIds'], $jmap['uid'], $jmap['@type']);

        $this->assertSame($ics, $this->patchJmap($ics, $jmap));
    }

    public function test_an_unchanged_recurring_jmap_task_writes_back_the_same_ics(): void
    {
        $ics = $this->todo("STATUS:NEEDS-ACTION\r\nRRULE:FREQ=YEARLY;BYDAY=MO,-1FR;BYMONTH=3;BYHOUR=9\r\n");
        $jmap = $this->read($ics);
        unset($jmap['id'], $jmap['taskListIds'], $jmap['uid'], $jmap['@type']);

        $this->assertSame($ics, $this->patchJmap($ics, $jmap));
    }

    private const OVERRIDE_BODY = "BEGIN:VTODO\r\nUID:t1\r\nDTSTAMP:20260101T000000Z\r\nRECURRENCE-ID;VALUE=DATE:20260720\r\n"
        ."SUMMARY:Parent\r\nDUE;VALUE=DATE:20260721\r\nSTATUS:IN-PROCESS\r\nPERCENT-COMPLETE:40\r\nEND:VTODO\r\n";

    public function test_override_patches_read_with_the_draft_07_names(): void
    {
        $task = $this->read($this->todo("RRULE:FREQ=MONTHLY;COUNT=3\r\n", self::OVERRIDE_BODY));
        $override = $task['recurrenceOverrides']['2026-07-20'];

        $this->assertSame('in-process', $override['progress']);
        $this->assertSame(40, $override['percentComplete']);
        $this->assertArrayNotHasKey('workflowStatus', $override);
    }

    public function test_override_patches_write_status_and_percent(): void
    {
        $out = $this->patchJmap(
            $this->todo("RRULE:FREQ=MONTHLY;COUNT=3\r\n", self::OVERRIDE_BODY),
            ['recurrenceOverrides' => ['2026-07-20' => ['progress' => 'completed', 'percentComplete' => 100]]],
        );

        $this->assertStringContainsString("STATUS:COMPLETED\r\n", $out);
        $this->assertStringContainsString("PERCENT-COMPLETE:100\r\n", $out);
    }

    public function test_override_patches_refuse_rest_names_and_bad_values(): void
    {
        try {
            JmapTaskMapper::toRestPayload(['recurrenceOverrides' => ['2026-07-20' => [
                'workflowStatus' => 'completed',
                'progress' => 'pending',
                'percentComplete' => 101,
            ]]]);
            $this->fail('Expected invalidProperties.');
        } catch (ApiHttpException $e) {
            $this->assertEqualsCanonicalizing([
                'recurrenceOverrides/2026-07-20/workflowStatus',
                'recurrenceOverrides/2026-07-20/progress',
                'recurrenceOverrides/2026-07-20/percentComplete',
            ], $e->invalidProperties());
        }
    }

    /**
     * @return array<string, mixed>
     */
    private function read(string $masterBody): array
    {
        $ics = str_starts_with($masterBody, 'BEGIN:VCALENDAR') ? $masterBody : $this->todo($masterBody);

        return JmapTaskMapper::fromRest($this->converter->tasksFromIcs($ics, 't1.ics', 'inbox')[0]);
    }

    private function todo(string $masterBody, string $extraComponents = ''): string
    {
        return "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//jtx//EN\r\n"
            ."BEGIN:VTODO\r\nUID:t1\r\nDTSTAMP:20260101T000000Z\r\nSUMMARY:Parent\r\nDUE;VALUE=DATE:20260620\r\n"
            .$masterBody."END:VTODO\r\n".$extraComponents."END:VCALENDAR\r\n";
    }

    /**
     * Mirrors TaskRepository::patch for a single-VTODO object, with the JMAP patch
     * turned into the REST payload first.
     *
     * @param  array<string, mixed>  $jmapPatch
     */
    private function patchJmap(string $ics, array $jmapPatch): string
    {
        $existing = $this->converter->tasksFromIcs($ics, 't1.ics', 'inbox')[0];
        $patch = JmapTaskMapper::toRestPayload($jmapPatch);

        return ICalendarInPlacePatcher::patch(
            $ics,
            $this->converter->icsFromTask($existing),
            $this->converter->icsFromTask(ConversionSupport::deepMergeTaskPatch($existing, $patch)),
        );
    }
}
