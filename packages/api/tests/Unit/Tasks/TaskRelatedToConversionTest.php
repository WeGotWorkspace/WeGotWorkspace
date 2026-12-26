<?php

declare(strict_types=1);

namespace Tests\Unit\Tasks;

use App\Services\Tasks\Conversion\ConversionSupport;
use App\Services\Tasks\Conversion\IcsJmapTaskConverter;
use App\Services\Tasks\Conversion\TaskRelatedTo;
use App\Services\VObject\ICalendarInPlacePatcher;
use PHPUnit\Framework\TestCase;

/**
 * RELATED-TO ↔ JSCalendar relatedTo for tasks (#1415): subtasks from Tasks.org,
 * jtx Board, Thunderbird and Apple Reminders link to their parent this way.
 */
final class TaskRelatedToConversionTest extends TestCase
{
    private IcsJmapTaskConverter $converter;

    protected function setUp(): void
    {
        parent::setUp();
        $this->converter = new IcsJmapTaskConverter;
    }

    public function test_reads_every_related_to_line_with_its_reltype(): void
    {
        $task = $this->read(
            "RELATED-TO:p0\r\nRELATED-TO;RELTYPE=CHILD:c1\r\nRELATED-TO;RELTYPE=SIBLING:s1\r\n"
            ."RELATED-TO;RELTYPE=FINISHTOSTART:f1\r\nRELATED-TO;RELTYPE=CHILD:c2\r\n"
        );

        $this->assertSame([
            'p0' => ['@type' => 'Relation', 'relation' => ['parent' => true]],
            'c1' => ['@type' => 'Relation', 'relation' => ['child' => true]],
            's1' => ['@type' => 'Relation', 'relation' => ['sibling' => true]],
            'f1' => ['@type' => 'Relation', 'relation' => ['finishtostart' => true]],
            'c2' => ['@type' => 'Relation', 'relation' => ['child' => true]],
        ], $task['relatedTo']);
        $this->assertArrayNotHasKey('RELATED-TO', $task['icsProps'] ?? []);
    }

    public function test_a_task_without_related_to_has_no_related_to_field(): void
    {
        $this->assertArrayNotHasKey('relatedTo', $this->read(''));
    }

    public function test_write_round_trips_every_link(): void
    {
        $ics = $this->converter->icsFromTask($this->read(
            "RELATED-TO;RELTYPE=PARENT:p0\r\nRELATED-TO;RELTYPE=CHILD:c1\r\nRELATED-TO;RELTYPE=SIBLING:s1\r\n"
        ));

        $this->assertStringContainsString("RELATED-TO;RELTYPE=PARENT:p0\r\n", $ics);
        $this->assertStringContainsString("RELATED-TO;RELTYPE=CHILD:c1\r\n", $ics);
        $this->assertStringContainsString("RELATED-TO;RELTYPE=SIBLING:s1\r\n", $ics);
    }

    public function test_setting_a_parent_writes_one_parent_line(): void
    {
        $ics = $this->converter->icsFromTask([
            'uid' => 'child-1',
            'title' => 'Draft invoice',
            'relatedTo' => ['parent-1' => ['@type' => 'Relation', 'relation' => ['parent' => true]]],
        ]);

        $this->assertSame(1, substr_count($ics, 'RELATED-TO'));
        $this->assertStringContainsString("RELATED-TO;RELTYPE=PARENT:parent-1\r\n", $ics);
    }

    public function test_a_cached_ics_props_link_is_not_written(): void
    {
        $ics = $this->converter->icsFromTask([
            'uid' => 'child-1',
            'title' => 'Draft invoice',
            'icsProps' => ['RELATED-TO' => 'p-1'],
        ]);

        $this->assertStringNotContainsString('RELATED-TO', $ics);
    }

    public function test_a_stored_link_to_the_task_itself_is_not_read(): void
    {
        $task = $this->read("RELATED-TO;RELTYPE=PARENT:t1\r\n");

        $this->assertArrayNotHasKey('relatedTo', $task);
    }

    public function test_a_link_to_the_task_itself_is_not_written(): void
    {
        $ics = $this->converter->icsFromTask([
            'uid' => 'self',
            'title' => 'Loop',
            'relatedTo' => ['self' => ['relation' => ['parent' => true]]],
        ]);

        $this->assertStringNotContainsString('RELATED-TO', $ics);
    }

    public function test_patch_to_a_new_parent_replaces_the_link(): void
    {
        $out = $this->patch("RELATED-TO:p0\r\n", [
            'relatedTo' => ['p1' => ['@type' => 'Relation', 'relation' => ['parent' => true]]],
        ]);

        $this->assertStringContainsString("RELATED-TO;RELTYPE=PARENT:p1\r\n", $out);
        $this->assertStringNotContainsString(':p0', $out);
    }

    public function test_patch_null_clears_the_links(): void
    {
        $out = $this->patch("RELATED-TO;RELTYPE=PARENT:p0\r\n", ['relatedTo' => null]);

        $this->assertStringNotContainsString('RELATED-TO', $out);
    }

    public function test_a_title_edit_keeps_a_link_without_reltype_byte_identical(): void
    {
        $out = $this->patch("RELATED-TO;X-JTX=1:p0\r\n", ['title' => 'Renamed']);

        $this->assertStringContainsString("RELATED-TO;X-JTX=1:p0\r\n", $out);
    }

    public function test_dropping_the_reltype_does_not_bring_the_stored_one_back(): void
    {
        $out = $this->patch("RELATED-TO;RELTYPE=CHILD:c1\r\n", [
            'relatedTo' => ['c1' => ['@type' => 'Relation', 'relation' => []]],
        ]);

        $this->assertStringContainsString("RELATED-TO:c1\r\n", $out);
        $this->assertStringNotContainsString('RELTYPE=CHILD', $out);
    }

    public function test_validation(): void
    {
        $this->assertNull(TaskRelatedTo::validationError(null));
        $this->assertNull(TaskRelatedTo::validationError([]));
        $this->assertNull(TaskRelatedTo::validationError(['p' => ['@type' => 'Relation', 'relation' => ['parent' => true]]]));
        $this->assertNull(TaskRelatedTo::validationError(['p' => []]));

        $this->assertNotNull(TaskRelatedTo::validationError('p'));
        $this->assertNotNull(TaskRelatedTo::validationError([['relation' => ['parent' => true]]]));
        $this->assertNotNull(TaskRelatedTo::validationError(['p' => ['relation' => ['parent' => false]]]));
        $this->assertNotNull(TaskRelatedTo::validationError(['p' => ['relation' => ['Parent' => true]]]));
        $this->assertNotNull(TaskRelatedTo::validationError(['p' => ['relation' => ['parent']]]));
        $this->assertNotNull(TaskRelatedTo::validationError(['p' => ['@type' => 'Link']]));
        $this->assertNotNull(TaskRelatedTo::validationError(["p\r\nX-EVIL:1" => []]));
        $this->assertNotNull(TaskRelatedTo::validationError([str_repeat('u', 256) => []]));
        $this->assertNotNull(TaskRelatedTo::validationError(['me' => []], 'me'));

        $tooMany = [];
        for ($i = 0; $i <= TaskRelatedTo::MAX_ENTRIES; $i++) {
            $tooMany['u'.$i] = [];
        }
        $this->assertNotNull(TaskRelatedTo::validationError($tooMany));
    }

    /**
     * @return array<string, mixed>
     */
    private function read(string $body): array
    {
        return $this->converter->tasksFromIcs($this->todo($body), 't1.ics', 'inbox')[0];
    }

    private function todo(string $body): string
    {
        return "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//jtx//EN\r\n"
            ."BEGIN:VTODO\r\nUID:t1\r\nDTSTAMP:20260101T000000Z\r\nSUMMARY:Parent\r\n"
            .$body."END:VTODO\r\nEND:VCALENDAR\r\n";
    }

    /**
     * @param  array<string, mixed>  $patch
     */
    private function patch(string $body, array $patch): string
    {
        $ics = $this->todo($body);
        $existing = $this->converter->tasksFromIcs($ics, 't1.ics', 'inbox')[0];

        return ICalendarInPlacePatcher::patch(
            $ics,
            $this->converter->icsFromTask($existing),
            $this->converter->icsFromTask(ConversionSupport::deepMergeTaskPatch($existing, $patch)),
        );
    }
}
