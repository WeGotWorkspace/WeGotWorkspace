<?php

declare(strict_types=1);

namespace Tests\Feature\Tasks;

use App\Models\CalendarObject;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * A WGW task edit patches the stored iCalendar instead of rebuilding it (#1392).
 * Input is a real Apple Reminders capture (macOS 26.6.2, CalDAV list).
 */
final class TaskInPlaceUpdateTest extends WgwDatabaseTestCase
{
    use TasksTestFixtures;

    private const FIXTURE = __DIR__.'/../../fixtures/Interop/RealClients/apple-reminders-macos26-todo.before.ics';

    private const OBJECT_URI = '7D77CEB3-3D5D-47A8-B7B6-D8E66232CAA1.ics';

    private string $taskId;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTasksFixtures();
        $ics = file_get_contents(self::FIXTURE);
        $this->assertIsString($ics);
        $this->taskId = $this->seedTaskViaPdo('bob', self::OBJECT_URI, $ics);
    }

    public function test_title_edit_keeps_everything_else_reminders_wrote(): void
    {
        $url = '/api/v1/tasks/items/'.rawurlencode($this->taskId);
        $etag = (string) $this->withBearer($this->userBearerToken())->getJson($url)->assertOk()->json('etag');
        $this->withBearer($this->userBearerToken())
            ->withHeader('If-Match', $etag)
            ->patchJson($url, ['title' => 'Renamed in WGW'])
            ->assertOk();

        $stored = (string) CalendarObject::query()->where('uri', self::OBJECT_URI)->firstOrFail()->calendardata;
        $this->assertStringContainsString("SUMMARY:Renamed in WGW\r\n", $stored);
        $this->assertStringContainsString("PRODID:-//Apple Inc.//iOS 26.6.2//EN\r\n", $stored);
        // The alarm keeps its identity and text (RT-T6)
        $this->assertStringContainsString("UID:FA244C6F-4678-4FF4-82AE-11E608EA9EB0\r\n", $stored);
        $this->assertStringContainsString("X-WR-ALARMUID:FA244C6F-4678-4FF4-82AE-11E608EA9EB0\r\n", $stored);
        $this->assertStringContainsString("DESCRIPTION:Reminder\r\n", $stored);
        // The stored open-ended VTIMEZONE is kept (RT-T8)
        $this->assertStringContainsString("RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU\r\n", $stored);
        $this->assertStringNotContainsString('TZUNTIL', $stored);
        $this->assertSame(1, substr_count($stored, 'BEGIN:VTIMEZONE'));
    }

    public function test_sort_order_patch_writes_apple_sort_order_and_other_edits_keep_it(): void
    {
        $url = '/api/v1/tasks/items/'.rawurlencode($this->taskId);
        $etag = (string) $this->withBearer($this->userBearerToken())->getJson($url)->assertOk()->json('etag');
        $this->withBearer($this->userBearerToken())
            ->withHeader('If-Match', $etag)
            ->patchJson($url, ['sortOrder' => 4096])
            ->assertOk()
            ->assertJsonPath('sortOrder', 4096);

        $stored = (string) CalendarObject::query()->where('uri', self::OBJECT_URI)->firstOrFail()->calendardata;
        $this->assertSame(1, substr_count($stored, "X-APPLE-SORT-ORDER:4096\r\n"));

        // A later edit that does not name the place keeps it.
        $etag = (string) $this->withBearer($this->userBearerToken())->getJson($url)->assertOk()->json('etag');
        $this->withBearer($this->userBearerToken())
            ->withHeader('If-Match', $etag)
            ->patchJson($url, ['title' => 'Renamed again'])
            ->assertOk()
            ->assertJsonPath('sortOrder', 4096);

        // Moving it again replaces the line instead of adding a second one.
        $etag = (string) $this->withBearer($this->userBearerToken())->getJson($url)->assertOk()->json('etag');
        $this->withBearer($this->userBearerToken())
            ->withHeader('If-Match', $etag)
            ->patchJson($url, ['sortOrder' => 1024])
            ->assertOk();
        $stored = (string) CalendarObject::query()->where('uri', self::OBJECT_URI)->firstOrFail()->calendardata;
        $this->assertSame(1, substr_count($stored, 'X-APPLE-SORT-ORDER'));
        $this->assertStringContainsString("X-APPLE-SORT-ORDER:1024\r\n", $stored);
    }

    public function test_sort_order_patch_rejects_a_negative_or_fractional_place(): void
    {
        $url = '/api/v1/tasks/items/'.rawurlencode($this->taskId);
        $etag = (string) $this->withBearer($this->userBearerToken())->getJson($url)->assertOk()->json('etag');
        foreach ([-1, 1.5, 'first'] as $bad) {
            $this->withBearer($this->userBearerToken())
                ->withHeader('If-Match', $etag)
                ->patchJson($url, ['sortOrder' => $bad])
                ->assertBadRequest();
        }
    }

    public function test_sequence_is_kept_on_title_edit_and_bumped_on_due_change(): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//jtx//EN\r\nBEGIN:VTODO\r\nUID:seq-1\r\nDTSTAMP:20260101T000000Z\r\n"
            ."SUMMARY:Seq\r\nDUE;VALUE=DATE:20260620\r\nSEQUENCE:3\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        $taskId = $this->seedTaskViaPdo('bob', 'seq-1.ics', $ics);
        $url = '/api/v1/tasks/items/'.rawurlencode($taskId);

        $this->patchTask($url, ['title' => 'Renamed']);
        $this->assertStringContainsString("SEQUENCE:3\r\n", $this->storedTodo('seq-1.ics'));

        $this->patchTask($url, ['due' => '2026-06-21']);
        $this->assertStringContainsString("SEQUENCE:4\r\n", $this->storedTodo('seq-1.ics'));
    }

    /**
     * #3145: an older app sends the rule it read in the legacy form. The same
     * rule in the other form is no change, so SEQUENCE and the RRULE stay.
     */
    public function test_the_same_rule_in_the_legacy_form_is_no_change(): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//jtx//EN\r\nBEGIN:VTODO\r\nUID:seq-2\r\nDTSTAMP:20260101T000000Z\r\n"
            ."SUMMARY:Seq\r\nDUE;VALUE=DATE:20260620\r\nSEQUENCE:3\r\nRRULE:FREQ=YEARLY;BYDAY=-1FR;BYMONTH=3\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        $taskId = $this->seedTaskViaPdo('bob', 'seq-2.ics', $ics);
        $url = '/api/v1/tasks/items/'.rawurlencode($taskId);

        $this->patchTask($url, ['title' => 'Renamed', 'recurrenceRules' => [
            ['@type' => 'RecurrenceRule', 'frequency' => 'yearly', 'byDay' => ['-1FR'], 'byMonth' => [3]],
        ]]);

        $stored = $this->storedTodo('seq-2.ics');
        $this->assertStringContainsString("SEQUENCE:3\r\n", $stored);
        $this->assertStringContainsString("RRULE:FREQ=YEARLY;BYDAY=-1FR;BYMONTH=3\r\n", $stored);
    }

    /**
     * The legacy form never carries byHour, so echoing it back must not drop BYHOUR.
     */
    public function test_the_legacy_form_keeps_byhour_on_patch_and_put(): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//jtx//EN\r\nBEGIN:VTODO\r\nUID:seq-3\r\nDTSTAMP:20260101T000000Z\r\n"
            ."SUMMARY:Seq\r\nDUE;VALUE=DATE:20260620\r\nSEQUENCE:3\r\nRRULE:FREQ=WEEKLY;BYDAY=MO;BYHOUR=9\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        $taskId = $this->seedTaskViaPdo('bob', 'seq-3.ics', $ics);
        $url = '/api/v1/tasks/items/'.rawurlencode($taskId);
        $rules = [['@type' => 'RecurrenceRule', 'frequency' => 'weekly', 'byDay' => ['MO']]];

        $this->patchTask($url, ['title' => 'Renamed', 'recurrenceRules' => $rules]);
        $stored = $this->storedTodo('seq-3.ics');
        $this->assertStringContainsString("SEQUENCE:3\r\n", $stored);
        $this->assertStringContainsString("RRULE:FREQ=WEEKLY;BYDAY=MO;BYHOUR=9\r\n", $stored);

        $task = $this->withBearer($this->userBearerToken())->getJson($url)->assertOk()->json();
        $etag = (string) $task['etag'];
        unset($task['etag'], $task['@type'], $task['taskListId'], $task['isDraft'], $task['sortOrder']);
        $task['title'] = 'Renamed again';
        $task['recurrenceRules'] = $rules;
        unset($task['recurrenceRulesLegacy']);
        $this->withBearer($this->userBearerToken())->withHeader('If-Match', $etag)->putJson($url, $task)->assertOk();
        $stored = $this->storedTodo('seq-3.ics');
        $this->assertStringContainsString("SEQUENCE:3\r\n", $stored);
        $this->assertStringContainsString("RRULE:FREQ=WEEKLY;BYDAY=MO;BYHOUR=9\r\n", $stored);

        // The web app converts a pre-#3145 cached rule to the RFC 8984 form, still without byHour.
        $converted = [['@type' => 'RecurrenceRule', 'frequency' => 'weekly', 'byDay' => [['@type' => 'NDay', 'day' => 'mo']]]];
        $this->patchTask($url, ['title' => 'Renamed 3', 'recurrenceRules' => $converted]);
        $stored = $this->storedTodo('seq-3.ics');
        $this->assertStringContainsString("SEQUENCE:3\r\n", $stored);
        $this->assertStringContainsString("RRULE:FREQ=WEEKLY;BYDAY=MO;BYHOUR=9\r\n", $stored);

        $task = $this->withBearer($this->userBearerToken())->getJson($url)->assertOk()->json();
        $etag = (string) $task['etag'];
        unset($task['etag'], $task['recurrenceRulesLegacy'], $task['@type'], $task['taskListId'], $task['isDraft'], $task['sortOrder']);
        $task['title'] = 'Renamed 4';
        $task['recurrenceRules'] = $converted;
        $this->withBearer($this->userBearerToken())->withHeader('If-Match', $etag)->putJson($url, $task)->assertOk();
        $stored = $this->storedTodo('seq-3.ics');
        $this->assertStringContainsString("SEQUENCE:3\r\n", $stored);
        $this->assertStringContainsString("RRULE:FREQ=WEEKLY;BYDAY=MO;BYHOUR=9\r\n", $stored);
    }

    /**
     * @param  array<string, mixed>  $patch
     */
    private function patchTask(string $url, array $patch): void
    {
        $etag = (string) $this->withBearer($this->userBearerToken())->getJson($url)->assertOk()->json('etag');
        $this->withBearer($this->userBearerToken())->withHeader('If-Match', $etag)->patchJson($url, $patch)->assertOk();
    }

    private function storedTodo(string $uri): string
    {
        return (string) CalendarObject::query()->where('uri', $uri)->firstOrFail()->calendardata;
    }
}
