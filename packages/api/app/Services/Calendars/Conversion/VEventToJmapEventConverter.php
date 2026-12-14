<?php

declare(strict_types=1);

namespace App\Services\Calendars\Conversion;

use App\Services\VObject\ICalendarDateList;
use App\Services\VObject\ICalendarDateTime;
use App\Services\VObject\ICalendarRecurrence;
use App\Services\VObject\ICalendarUid;
use App\Services\VObject\VObjectPayloadGuard;
use Sabre\VObject\Component\VAlarm;
use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\Component\VEvent;
use Sabre\VObject\Property;

final class VEventToJmapEventConverter
{
    public function __construct(
        private readonly VObjectPayloadGuard $guard = new VObjectPayloadGuard,
    ) {}

    /**
     * @return list<array<string, mixed>>
     */
    public function convertAll(string $ics): array
    {
        $document = $this->guard->readICalendar($ics, 'calendars', 'debug');

        $events = [];
        foreach (RecurrenceOverrideSupport::groupRecurrenceSeries(
            CalendarConversionSupport::veventsFromCalendar($document)
        ) as $series) {
            $event = $this->convertVEvent($series['master'], $document);
            if ($series['overrides'] !== []) {
                $overrides = RecurrenceOverrideSupport::recurrenceOverridesFromVevents(
                    $series['master'],
                    $series['overrides'],
                );
                if ($overrides !== []) {
                    // RDATE keys (empty patches) stay next to the override VEVENTs (RT-7, #1399).
                    $rdates = is_array($event['recurrenceOverrides'] ?? null) ? $event['recurrenceOverrides'] : [];
                    $event['recurrenceOverrides'] = array_replace($rdates, $overrides);
                }
            }
            $events[] = $event;
        }

        if ($events === []) {
            throw new \InvalidArgumentException('No VEVENT component found in iCalendar document.');
        }

        return $events;
    }

    /**
     * @return array<string, mixed>
     */
    public function convert(string $ics): array
    {
        return $this->convertAll($ics)[0];
    }

    /**
     * @return array<string, mixed>
     */
    public function convertVEvent(VEvent $vevent, VCalendar $document): array
    {
        $event = [
            '@type' => 'Event',
        ];

        if (isset($vevent->UID)) {
            $event['uid'] = trim((string) $vevent->UID->getValue());
        } else {
            $event['uid'] = ICalendarUid::fromSeed((string) $vevent->serialize());
        }

        if (isset($vevent->SUMMARY)) {
            $event['title'] = trim((string) $vevent->SUMMARY->getValue());
        }

        if (isset($vevent->DESCRIPTION)) {
            $description = trim((string) $vevent->DESCRIPTION->getValue());
            if ($description !== '') {
                $event['description'] = $description;
            }
        }

        $showWithoutTime = false;
        $timeZone = null;

        if (isset($vevent->DTSTART)) {
            $start = ICalendarDateTime::fromProperty($vevent->DTSTART);
            $event['start'] = $start['value'];
            $showWithoutTime = $start['showWithoutTime'];
            $timeZone = $start['timeZone'];
        }

        if (isset($vevent->DTEND)) {
            $end = ICalendarDateTime::fromProperty($vevent->DTEND);
            $event['end'] = $end['value'];
            $showWithoutTime = $showWithoutTime || $end['showWithoutTime'];
            $timeZone ??= $end['timeZone'];
            if (isset($event['start'])) {
                $duration = CalendarConversionSupport::durationBetweenJmapDateTimes(
                    $event['start'],
                    $end['value'],
                );
                if ($duration !== null) {
                    $event['duration'] = $duration;
                }
            }
        } elseif (isset($vevent->DURATION)) {
            $event['duration'] = trim((string) $vevent->DURATION->getValue());
        }

        if ($showWithoutTime) {
            $event['showWithoutTime'] = true;
        }

        if ($timeZone !== null && $timeZone !== '') {
            $event['timeZone'] = $timeZone;
        }

        if (isset($vevent->RRULE)) {
            $rules = [];
            foreach ($vevent->select('RRULE') as $property) {
                $rules[] = ICalendarRecurrence::ruleFromProperty($property);
            }
            if ($rules !== []) {
                $event['recurrenceRules'] = $rules;
            }
        }

        if (isset($vevent->EXRULE)) {
            $excludedRules = [];
            foreach ($vevent->select('EXRULE') as $property) {
                $excludedRules[] = ICalendarRecurrence::ruleFromProperty($property);
            }
            if ($excludedRules !== []) {
                $event['excludedRecurrenceRules'] = $excludedRules;
            }
        }

        if (isset($vevent->EXDATE)) {
            $excluded = [];
            foreach ($vevent->select('EXDATE') as $property) {
                foreach (ICalendarDateList::jmapValuesFromProperty($property) as $part) {
                    $excluded[] = $part;
                }
            }
            if ($excluded !== []) {
                $event['excludedRecurrenceDates'] = array_values(array_unique($excluded));
            }
        }

        if (isset($vevent->RDATE)) {
            $overrides = [];
            foreach ($vevent->select('RDATE') as $property) {
                foreach (ICalendarDateList::jmapValuesFromProperty($property) as $key) {
                    if (! isset($overrides[$key])) {
                        $overrides[$key] = [];
                    }
                }
            }
            if ($overrides !== []) {
                $event['recurrenceOverrides'] = $overrides;
            }
        }

        LocationConversionSupport::readLocationsAndLinks($vevent, $event);
        $this->readEndTimeZone($vevent, $event);

        // RFC 7986 COLOR <-> RFC 8984 color (RT-11, #1402).
        if (isset($vevent->COLOR)) {
            $color = trim((string) $vevent->COLOR->getValue());
            if ($color !== '') {
                $event['color'] = $color;
            }
        }

        if (isset($vevent->STATUS)) {
            $status = strtolower(trim((string) $vevent->STATUS->getValue()));
            if (in_array($status, ['confirmed', 'cancelled', 'tentative'], true)) {
                $event['status'] = $status;
            }
        }

        if (isset($vevent->TRANSP)) {
            $transp = strtolower(trim((string) $vevent->TRANSP->getValue()));
            $event['freeBusyStatus'] = $transp === 'transparent' ? 'free' : 'busy';
        }

        if (isset($event['status']) && $event['status'] === 'tentative') {
            $event['freeBusyStatus'] = 'tentative';
        }

        if (isset($vevent->CLASS)) {
            $class = strtolower(trim((string) $vevent->CLASS->getValue()));
            if ($class !== '') {
                // RFC 5545 §3.8.1.3: unknown CLASS values are treated as PRIVATE.
                $event['privacy'] = $class === 'public' || $class === 'private'
                    ? $class
                    : 'secret';
            }
        }

        if (isset($vevent->CREATED)) {
            $event['created'] = ICalendarDateTime::fromProperty($vevent->CREATED)['value'];
        }

        if (isset($vevent->{'LAST-MODIFIED'})) {
            $event['updated'] = ICalendarDateTime::fromProperty($vevent->{'LAST-MODIFIED'})['value'];
        } elseif (isset($vevent->DTSTAMP)) {
            $event['updated'] = ICalendarDateTime::fromProperty($vevent->DTSTAMP)['value'];
        }

        if (isset($vevent->SEQUENCE)) {
            $event['sequence'] = (int) $vevent->SEQUENCE->getValue();
        }

        if (isset($vevent->PRIORITY)) {
            $event['priority'] = (int) $vevent->PRIORITY->getValue();
        }

        if (isset($vevent->CATEGORIES)) {
            $categories = [];
            foreach ($vevent->CATEGORIES as $category) {
                $categories = array_merge($categories, $category->getParts());
            }
            $categories = array_values(array_filter(array_map('trim', $categories), static fn (string $v): bool => $v !== ''));
            if ($categories !== []) {
                $event['categories'] = $categories;
            }
        }

        ParticipantConversionSupport::readParticipants($vevent, $event);
        $this->convertAlerts($vevent, $event);
        TimeZoneSupport::attachTimeZonesToEvent($document, $event);
        $this->convertIcsProps($document, $vevent, $event);

        return $event;
    }

    /**
     * @param  array<string, mixed>  $event
     */
    private function convertAlerts(VEvent $vevent, array &$event): void
    {
        $alerts = [];
        $index = 0;

        foreach ($vevent->select('VALARM') as $valarm) {
            if (! $valarm instanceof VAlarm) {
                continue;
            }
            $alert = CalendarConversionSupport::alertFromValarm($valarm);
            if ($alert !== null) {
                $alerts['alert'.(++$index)] = $alert;
            }
        }

        if ($alerts !== []) {
            $event['alerts'] = $alerts;
        }
    }

    /**
     * @param  array<string, mixed>  $event
     */
    private function convertIcsProps(VCalendar $document, VEvent $vevent, array &$event): void
    {
        $known = [
            'UID', 'SUMMARY', 'DESCRIPTION', 'DTSTART', 'DTEND', 'DURATION', 'RRULE', 'EXRULE', 'EXDATE', 'RDATE',
            'LOCATION', 'GEO', 'URL', 'CONFERENCE', 'X-GOOGLE-CONFERENCE', 'X-MICROSOFT-SKYPETEAMSMEETINGURL',
            'ATTACH', 'STATUS', 'TRANSP', 'CLASS', 'CREATED', 'LAST-MODIFIED', 'DTSTAMP',
            'SEQUENCE', 'PRIORITY', 'CATEGORIES', 'ORGANIZER', 'ATTENDEE', 'RECURRENCE-ID', 'COLOR',
        ];

        $props = [];
        foreach ($vevent->children() as $child) {
            if (! $child instanceof Property) {
                continue;
            }
            $name = strtoupper($child->name);
            if (in_array($name, $known, true)) {
                continue;
            }
            $props[$name] = trim((string) $child->getValue());
        }

        if ($props !== []) {
            $event['icsProps'] = $props;
        }
    }

    /**
     * A DTEND in another zone than DTSTART (a flight) keeps its zone as an RFC
     * 8984 Location with relativeTo "end", and the duration is measured between
     * the two instants instead of the two wall-clock times (RT-6, #1397).
     *
     * @param  array<string, mixed>  $event
     */
    private function readEndTimeZone(VEvent $vevent, array &$event): void
    {
        if (! isset($vevent->DTSTART, $vevent->DTEND) || ($event['showWithoutTime'] ?? false) === true) {
            return;
        }
        $startZone = isset($vevent->DTSTART['TZID']) ? trim((string) $vevent->DTSTART['TZID']) : '';
        $endZone = isset($vevent->DTEND['TZID']) ? trim((string) $vevent->DTEND['TZID']) : '';
        if ($startZone === '' || $endZone === '' || $startZone === $endZone) {
            return;
        }

        try {
            $duration = CalendarConversionSupport::durationBetweenInstants($vevent->DTSTART->getDateTime(), $vevent->DTEND->getDateTime());
        } catch (\Throwable) {
            return;
        }
        if ($duration !== null) {
            $event['duration'] = $duration;
        }
        $locations = isset($event['locations']) && is_array($event['locations']) ? $event['locations'] : [];
        $locations[CalendarConversionSupport::END_TIME_ZONE_LOCATION] = [
            '@type' => 'Location',
            'relativeTo' => 'end',
            'timeZone' => $endZone,
        ];
        $event['locations'] = $locations;
    }
}
