<?php

declare(strict_types=1);

namespace App\Services\Notify;

use DateTimeImmutable;
use Sabre\VObject\Component;
use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\Property\ICalendar\DateTime as DateTimeProperty;

/**
 * Structured facts + copy for calendar/tasks alert_due: event title + when.
 */
final class AlertDueNotify
{
    /**
     * @return array{
     *     summary: string,
     *     uid: string,
     *     start: string,
     *     end: string|null,
     *     navigate: string,
     *     tag: string
     * }
     */
    public static function eventData(
        string $domain,
        string $summary,
        DateTimeImmutable $start,
        ?DateTimeImmutable $end,
        string $navigate,
        string $tag,
        bool $allDay = false,
        string $uid = '',
    ): array {
        return [
            'summary' => trim($summary),
            'uid' => trim($uid),
            'start' => NotificationCopyFormatter::dateFact($start, $allDay) ?? $start->format(DATE_ATOM),
            'end' => NotificationCopyFormatter::dateFact($end, $allDay),
            'navigate' => $navigate,
            'tag' => $tag,
        ];
    }

    /**
     * @param  array<string, mixed>  $data
     * @return array{title: string, body: string|null}
     */
    public static function formatCopy(string $domain, array $data): array
    {
        $title = trim((string) ($data['summary'] ?? ''));
        if ($title === '') {
            $title = $domain === 'tasks' ? 'Task reminder' : 'Calendar reminder';
        }
        $start = NotificationCopyFormatter::parseDate($data['start'] ?? null);
        $end = NotificationCopyFormatter::parseDate($data['end'] ?? null);
        $body = $start instanceof DateTimeImmutable
            ? (NotificationCopyFormatter::isDateOnly($data['start'] ?? null)
                ? ($domain === 'tasks' ? 'Due '.$start->format('D j M') : $start->format('D j M'))
                : self::whenLabel($domain, $start, $end))
            : null;

        return [
            'title' => $title,
            'body' => $body,
        ];
    }

    /** The title a reminder shows: the first SUMMARY of an event, else of a task. */
    public static function summaryOf(VCalendar $calendar): string
    {
        foreach (['VEVENT', 'VTODO'] as $name) {
            foreach ($calendar->select($name) as $component) {
                if (isset($component->SUMMARY)) {
                    return trim((string) $component->SUMMARY->getValue());
                }
            }
        }

        return '';
    }

    /**
     * The title of the occurrence that starts at `$start`: the component
     * overriding it (by RECURRENCE-ID, or moved there by its DTSTART) when it
     * has a SUMMARY, else the series' own, else the first one.
     */
    public static function summaryForOccurrence(VCalendar $calendar, ?DateTimeImmutable $start, bool $dateOnly): string
    {
        $master = null;
        foreach (['VEVENT', 'VTODO'] as $name) {
            foreach ($calendar->select($name) as $component) {
                if (! $component instanceof Component) {
                    continue;
                }
                if ($component->select('RECURRENCE-ID') === []) {
                    $master ??= $component;

                    continue;
                }
                if (! isset($component->SUMMARY) || ! $start instanceof DateTimeImmutable) {
                    continue;
                }
                foreach (['RECURRENCE-ID', 'DTSTART'] as $property) {
                    foreach ($component->select($property) as $candidate) {
                        if (self::sameStart($candidate, $start, $dateOnly)) {
                            return trim((string) $component->SUMMARY->getValue());
                        }
                    }
                }
            }
        }
        if ($master !== null && isset($master->SUMMARY)) {
            return trim((string) $master->SUMMARY->getValue());
        }

        return self::summaryOf($calendar);
    }

    private static function sameStart(mixed $property, DateTimeImmutable $start, bool $dateOnly): bool
    {
        if (! $property instanceof DateTimeProperty) {
            return false;
        }
        try {
            $at = DateTimeImmutable::createFromInterface($property->getDateTime());
        } catch (\Throwable) {
            return false;
        }
        if (! $property->hasTime()) {
            return $dateOnly && $at->format('Y-m-d') === $start->format('Y-m-d');
        }

        return ! $dateOnly && $at->getTimestamp() === $start->getTimestamp();
    }

    public static function whenLabel(string $domain, DateTimeImmutable $start, ?DateTimeImmutable $end): string
    {
        $day = $start->format('D j M');
        $startTime = $start->format('H:i');
        if ($domain === 'tasks') {
            return 'Due '.$day.' · '.$startTime;
        }
        if ($end instanceof DateTimeImmutable && $end != $start) {
            $endTime = $end->format('H:i');
            if ($end->format('Ymd') === $start->format('Ymd')) {
                return $day.' · '.$startTime.' – '.$endTime;
            }

            return $day.' · '.$startTime.' – '.$end->format('D j M · H:i');
        }

        return $day.' · '.$startTime;
    }
}
