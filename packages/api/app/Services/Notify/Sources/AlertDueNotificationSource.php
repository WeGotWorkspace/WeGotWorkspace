<?php

declare(strict_types=1);

namespace App\Services\Notify\Sources;

use App\Models\CalendarInstance;
use App\Models\CalendarObject;
use App\Services\Notify\AlertDueNotify;
use App\Services\Notify\AlertDueScheduler;
use App\Services\Notify\NotificationCopyFormatter;
use App\Services\Notify\NotificationSource;
use Sabre\DAV\Sharing\Plugin as SharingPlugin;
use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\Reader;

/**
 * Reminders from their event or task (#3034, chunk B3). A row keeps the uid
 * and the occurrence's dates; the title is read when the row is shown, from
 * the event or task in a calendar or task list the reader owns, which is
 * where {@see AlertDueScheduler} found them. Gone, or no longer the
 * reader's: nothing.
 */
final class AlertDueNotificationSource implements NotificationSource
{
    /** What a reminder row keeps: the uid and the occurrence's dates. */
    private const REFERENCES = ['end', 'start', 'uid'];

    /** Copied text that rows written before chunk B3 carry. */
    private const TEXT_KEYS = ['summary'];

    public function kinds(): array
    {
        return ['calendar.alert_due', 'tasks.alert_due'];
    }

    public function handles(array $data): bool
    {
        foreach (self::TEXT_KEYS as $key) {
            if (array_key_exists($key, $data)) {
                return false;
            }
        }

        return is_string($data['uid'] ?? null) && $data['uid'] !== '';
    }

    public function references(array $facts): array
    {
        return array_intersect_key($facts, array_flip(self::REFERENCES));
    }

    public function resolve(string $reader, array $rows): array
    {
        $calendars = $this->calendars($reader, array_values(array_unique(array_map(
            static fn ($row): string => (string) ((is_array($row->data) ? $row->data : [])['uid'] ?? ''),
            $rows,
        ))));

        $out = [];
        foreach ($rows as $row) {
            $data = is_array($row->data) ? $row->data : [];
            $calendar = $calendars[(string) ($data['uid'] ?? '')] ?? null;
            if ($calendar === null) {
                $out[(string) $row->id] = null;

                continue;
            }
            $startFact = $data['start'] ?? null;
            $summary = AlertDueNotify::summaryForOccurrence(
                $calendar,
                NotificationCopyFormatter::parseDate($startFact),
                NotificationCopyFormatter::isDateOnly($startFact),
            );
            $out[(string) $row->id] = [...$data, 'summary' => $summary];
        }

        return $out;
    }

    /**
     * The calendar of each uid among the reader's own calendars and task
     * lists: one query for the collections, one for the objects.
     *
     * @param  list<string>  $uids
     * @return array<string, VCalendar>
     */
    private function calendars(string $reader, array $uids): array
    {
        $uids = array_values(array_filter($uids, static fn (string $uid): bool => $uid !== ''));
        if ($uids === []) {
            return [];
        }
        $collections = CalendarInstance::query()
            ->where('principaluri', 'principals/'.$reader)
            ->whereIn('access', [SharingPlugin::ACCESS_NOTSHARED, SharingPlugin::ACCESS_SHAREDOWNER])
            ->pluck('calendarid')
            ->all();
        if ($collections === []) {
            return [];
        }
        $out = [];
        $objects = CalendarObject::query()
            ->whereIn('calendarid', $collections)
            ->whereIn('uid', $uids)
            ->whereIn('componenttype', ['VEVENT', 'VTODO'])
            ->orderBy('id')
            ->get(['uid', 'calendardata']);
        foreach ($objects as $object) {
            if (isset($out[(string) $object->uid])) {
                continue;
            }
            $raw = is_string($object->calendardata) ? $object->calendardata : '';
            try {
                $calendar = $raw === '' ? null : Reader::read($raw);
            } catch (\Throwable) {
                $calendar = null;
            }
            if ($calendar instanceof VCalendar) {
                $out[(string) $object->uid] = $calendar;
            }
        }

        return $out;
    }
}
