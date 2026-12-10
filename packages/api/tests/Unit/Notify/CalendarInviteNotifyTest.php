<?php

declare(strict_types=1);

namespace Tests\Unit\Notify;

use App\Services\Notify\CalendarInviteNotify;
use DateTimeImmutable;
use DateTimeZone;
use PHPUnit\Framework\TestCase;
use Sabre\VObject\Reader;

final class CalendarInviteNotifyTest extends TestCase
{
    public function test_facts_and_formatted_copy_include_when_and_where(): void
    {
        $start = new DateTimeImmutable('2026-09-19T09:00:00Z', new DateTimeZone('UTC'));
        $end = new DateTimeImmutable('2026-09-19T12:00:00Z', new DateTimeZone('UTC'));
        $data = CalendarInviteNotify::eventData(
            'Nathalie',
            'Zaterdag Open',
            $start,
            $end,
            'Dorpsstraat',
            'uid-1',
        );

        $this->assertSame('Nathalie', $data['actor']);
        $this->assertSame('Zaterdag Open', $data['summary']);
        $this->assertSame('Dorpsstraat', $data['location']);
        $this->assertSame('/calendar?invite=uid-1', $data['navigate']);
        $this->assertSame('calendar.invite:uid-1', $data['tag']);
        $this->assertSame('calendar.invite:uid-1', $data['dedupe_key']);
        $this->assertTrue($data['supersede']);
        $this->assertArrayNotHasKey('title', $data);

        $copy = CalendarInviteNotify::formatCopy($data);
        $this->assertSame('Nathalie invited you to Zaterdag Open', $copy['title']);
        $this->assertSame('Sat 19 Sep · 09:00 – 12:00 · Dorpsstraat', $copy['body']);
    }

    public function test_all_day_event_is_stored_as_a_date_and_worded_as_a_day(): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//t//EN\r\nBEGIN:VEVENT\r\nUID:u\r\n"
            ."DTSTAMP:20261201T000000Z\r\nDTSTART;VALUE=DATE:20261208\r\nDTEND;VALUE=DATE:20261209\r\n"
            ."SUMMARY:Holiday\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        $vevent = Reader::read($ics)->VEVENT;
        $this->assertFalse($vevent->DTSTART->hasTime());
        $start = DateTimeImmutable::createFromInterface($vevent->DTSTART->getDateTime());
        $end = DateTimeImmutable::createFromInterface($vevent->DTEND->getDateTime());

        $data = CalendarInviteNotify::eventData('Nathalie', 'Holiday', $start, $end, null, 'uid-4', true);

        $this->assertSame('2026-12-08', $data['start']);
        $this->assertSame('2026-12-09', $data['end']);
        $this->assertSame('Tue 8 Dec', CalendarInviteNotify::formatCopy($data)['body']);
    }

    public function test_empty_summary_falls_back(): void
    {
        $data = CalendarInviteNotify::eventData('Bob', '  ', null, null, null, 'uid-2');

        $this->assertSame('Bob invited you to an event', CalendarInviteNotify::formatCopy($data)['title']);
        $this->assertNull(CalendarInviteNotify::formatCopy($data)['body']);
    }

    public function test_clear_data_marks_dedupe_for_withdraw(): void
    {
        $data = CalendarInviteNotify::clearData('uid-3');

        $this->assertSame('calendar.invite:uid-3', $data['dedupe_key']);
        $this->assertTrue($data['clear']);
    }
}
