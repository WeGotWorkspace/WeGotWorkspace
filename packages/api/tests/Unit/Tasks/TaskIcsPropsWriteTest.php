<?php

declare(strict_types=1);

namespace Tests\Unit\Tasks;

use App\Services\Tasks\Conversion\TaskConversionSupport;
use PHPUnit\Framework\TestCase;
use Sabre\VObject\Component\VCalendar;

/**
 * The caller-input filter for smuggled `icsProps`: mapped properties, split names
 * and line breaks must never reach the stored VTODO.
 */
final class TaskIcsPropsWriteTest extends TestCase
{
    /**
     * @param  array<string, mixed>  $icsProps
     */
    private function write(array $icsProps): string
    {
        $calendar = new VCalendar;
        $todo = $calendar->add('VTODO', ['UID' => 'u1']);
        TaskConversionSupport::writeIcsPropsToVtodo($todo, ['icsProps' => $icsProps]);

        return $calendar->serialize();
    }

    public function test_bare_attendee_and_organizer_are_dropped(): void
    {
        $ics = $this->write(['ATTENDEE' => 'mailto:eve@example.test', 'ORGANIZER' => 'mailto:eve@example.test']);

        $this->assertStringNotContainsString('ATTENDEE', $ics);
        $this->assertStringNotContainsString('ORGANIZER', $ics);
    }

    public function test_split_names_are_dropped(): void
    {
        $ics = $this->write([
            '.ATTENDEE' => 'mailto:eve@example.test',
            '.ORGANIZER' => 'mailto:eve@example.test',
            'ATTENDEE;CN=Dave' => 'mailto:dave@example.test',
        ]);

        $this->assertStringNotContainsString('ATTENDEE', $ics);
        $this->assertStringNotContainsString('ORGANIZER', $ics);
        $this->assertStringNotContainsString('eve@example.test', $ics);
        $this->assertStringNotContainsString('dave@example.test', $ics);
    }

    public function test_line_break_values_are_dropped(): void
    {
        $ics = $this->write([
            'X-ONE' => "a\r\nATTENDEE:mailto:eve@example.test",
            'X-TWO' => "a\nORGANIZER:mailto:eve@example.test",
        ]);

        $this->assertStringNotContainsString('ATTENDEE', $ics);
        $this->assertStringNotContainsString('ORGANIZER', $ics);
        $this->assertStringNotContainsString('X-ONE', $ics);
        $this->assertStringNotContainsString('X-TWO', $ics);
    }

    public function test_custom_property_is_kept_next_to_dropped_ones(): void
    {
        $ics = $this->write(['ORGANIZER' => 'mailto:eve@example.test', 'X-CUSTOM-PROP' => 'kept']);

        $this->assertStringContainsString('X-CUSTOM-PROP:kept', $ics);
        $this->assertStringNotContainsString('ORGANIZER', $ics);
    }
}
