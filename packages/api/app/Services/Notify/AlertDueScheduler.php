<?php

declare(strict_types=1);

namespace App\Services\Notify;

use App\Events\EventDispatch;
use App\Models\CalendarInstance;
use App\Models\CalendarObject;
use App\Services\Calendars\CalendarEventExpansionService;
use App\Services\Calendars\CalendarMeetLinkHref;
use App\Services\Calendars\CalendarObjectFacts;
use App\Services\VObject\ICalendarAlarmTrigger;
use DateInterval;
use DateTimeImmutable;
use DateTimeZone;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Sabre\DAV\Sharing\Plugin as SharingPlugin;
use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\Component\VEvent;
use Sabre\VObject\Component\VTodo;
use Sabre\VObject\Property\ICalendar\DateTime as IcsDateTime;
use Sabre\VObject\Reader;
use Sabre\VObject\Recur\EventIterator;

final class AlertDueScheduler
{
    public function __construct(
        private readonly EventDispatch $events,
        private readonly CalendarEventExpansionService $expansion,
        private readonly CalendarObjectFacts $facts = new CalendarObjectFacts(new CalendarMeetLinkHref),
    ) {}

    public function scan(?DateTimeImmutable $now = null): int
    {
        if (! Schema::connection('wgw')->hasTable('calendarobjects')) {
            return 0;
        }

        $now = $now ?? new DateTimeImmutable('now', new DateTimeZone('UTC'));
        $windowStart = $now->sub(new DateInterval('PT90S'));
        $windowEnd = $now->add(new DateInterval('PT30S'));
        $fired = 0;
        $this->warnOnNullCalendarData();

        // Objects written since the last scan get their facts first; the
        // alarm flag replaces a text search in the raw data (#3036).
        $this->facts->refresh();
        $objects = CalendarObject::query()
            ->whereIn('componenttype', ['VEVENT', 'VTODO'])
            ->whereIn('id', $this->facts->objectIds(CalendarObjectFacts::ALARM))
            ->limit(500)
            ->get();

        foreach ($objects as $object) {
            if (! is_string($object->calendardata)) {
                Log::error('Skipping calendar object with null calendardata.', [
                    'id' => $object->id,
                    'uri' => $object->uri,
                ]);

                continue;
            }
            $raw = $object->calendardata;
            if ($raw === '') {
                continue;
            }
            try {
                $parsed = Reader::read($raw);
            } catch (\Throwable) {
                continue;
            }
            if (! $parsed instanceof VCalendar) {
                continue;
            }
            $owners = $this->ownerUsernames((int) $object->calendarid);
            if ($owners === []) {
                continue;
            }
            $domain = ((string) $object->componenttype) === 'VTODO' ? 'tasks' : 'calendar';
            $navigate = $domain === 'tasks' ? '/tasks' : '/calendar';
            $uid = (string) $object->uid;
            $summary = $this->summary($parsed);
            $scope = app(NotificationProjects::class)->scopeForCollection((int) $object->calendarid);

            foreach ($parsed->select('VEVENT') as $vevent) {
                if (! $vevent instanceof VEvent) {
                    continue;
                }
                $fired += $this->fireAlarmsForComponent(
                    $vevent,
                    $owners,
                    $domain,
                    $uid,
                    $navigate,
                    $summary,
                    $scope,
                    $windowStart,
                    $windowEnd,
                    $now,
                );
            }
            foreach ($parsed->select('VTODO') as $vtodo) {
                if (! $vtodo instanceof VTodo) {
                    continue;
                }
                $fired += $this->fireAlarmsForComponent(
                    $vtodo,
                    $owners,
                    $domain,
                    $uid,
                    $navigate,
                    $summary,
                    $scope,
                    $windowStart,
                    $windowEnd,
                    $now,
                );
            }
        }

        return $fired;
    }

    private function warnOnNullCalendarData(): void
    {
        if (Cache::has('alerts:null-calendardata-warned')) {
            return;
        }

        $query = CalendarObject::query()
            ->whereIn('componenttype', ['VEVENT', 'VTODO'])
            ->whereNull('calendardata');

        $count = (clone $query)->count();
        if ($count === 0 || ! Cache::add('alerts:null-calendardata-warned', true, 3600)) {
            return;
        }

        $ids = (clone $query)
            ->orderBy('id')
            ->limit(5)
            ->pluck('id')
            ->map(static fn (mixed $id): int => (int) $id)
            ->values()
            ->all();

        Log::error(sprintf('%d calendar objects with NULL calendardata skipped', $count), [
            'count' => $count,
            'ids' => $ids,
        ]);
    }

    /**
     * @param  list<string>  $owners
     * @param  array{projectId: ?string, groupSlug: ?string}  $scope
     */
    private function fireAlarmsForComponent(
        VEvent|VTodo $component,
        array $owners,
        string $domain,
        string $uid,
        string $navigate,
        string $summary,
        array $scope,
        DateTimeImmutable $windowStart,
        DateTimeImmutable $windowEnd,
        DateTimeImmutable $now,
    ): int {
        $alarms = $component->select('VALARM');
        if ($alarms === []) {
            return 0;
        }
        $occurrences = $this->occurrences($component, $now);
        $fired = 0;
        $alarmIndex = 0;
        foreach ($alarms as $valarm) {
            $alarmIndex++;
            $action = isset($valarm->ACTION) ? strtoupper(trim((string) $valarm->ACTION->getValue())) : 'DISPLAY';
            if ($action !== 'DISPLAY' && $action !== 'AUDIO') {
                continue;
            }
            $parsed = ICalendarAlarmTrigger::fromValarm($valarm);
            if ($parsed === null) {
                continue;
            }
            foreach ($occurrences as $occurrenceStart) {
                $triggerAt = $this->triggerAt($parsed, $component, $occurrenceStart);
                if ($triggerAt === null) {
                    continue;
                }
                if ($triggerAt < $windowStart || $triggerAt > $windowEnd) {
                    continue;
                }
                $occurrenceKey = $occurrenceStart->setTimezone(new DateTimeZone('UTC'))->format('Ymd\THis\Z');
                $dedupe = $domain.'.alert_due:'.$uid.':'.$occurrenceKey.':'.$alarmIndex;
                $copy = AlertDueNotify::eventData(
                    $domain,
                    $summary,
                    $occurrenceStart,
                    $this->endDate($component, $occurrenceStart),
                    $navigate,
                    $dedupe,
                    $this->isDateOnly($component),
                );
                $this->events->fireMutation(
                    actor: 'system',
                    domain: $domain,
                    action: 'alert_due',
                    target: $uid,
                    data: [
                        'recipients' => $owners,
                        ...$copy,
                        'dedupe_key' => $dedupe,
                        'trigger' => $parsed,
                        ...$scope,
                    ],
                    eventId: $dedupe,
                );
                $fired++;
            }
        }

        return $fired;
    }

    /**
     * @param  array{kind: string, offset?: string, relatedTo?: string, when?: string}  $parsed
     */
    private function triggerAt(array $parsed, VEvent|VTodo $component, DateTimeImmutable $occurrenceStart): ?DateTimeImmutable
    {
        if ($parsed['kind'] === 'absolute') {
            $when = $parsed['when'] ?? '';
            if ($when === '') {
                return null;
            }
            try {
                return (new DateTimeImmutable($when))->setTimezone(new DateTimeZone('UTC'));
            } catch (\Throwable) {
                return null;
            }
        }
        $offset = $parsed['offset'] ?? '';
        if ($offset === '') {
            return null;
        }
        $anchor = $occurrenceStart;
        if (($parsed['relatedTo'] ?? 'start') === 'end') {
            $anchor = $this->endDate($component, $occurrenceStart);
        }

        return $this->applyIcalDuration($anchor, $offset);
    }

    /**
     * @return list<DateTimeImmutable>
     */
    private function occurrences(VEvent|VTodo $component, DateTimeImmutable $now): array
    {
        if (! isset($component->RRULE) && ! isset($component->RDATE)) {
            $start = $this->startDate($component);

            return $start !== null ? [$start] : [];
        }
        try {
            $windowStart = $now->sub(new DateInterval('P1D'));
            $anchored = $this->expansion->anchorNearWindow([clone $component], $windowStart)[0];
            $iterator = new EventIterator($anchored, null, $now->getTimezone());
            $iterator->fastForward($windowStart);
            $out = [];
            $guard = 0;
            while ($iterator->valid() && $guard < 32) {
                $out[] = DateTimeImmutable::createFromInterface($iterator->getDtStart())->setTimezone(new DateTimeZone('UTC'));
                $iterator->next();
                $guard++;
                $last = $out[array_key_last($out)];
                if ($last > $now->add(new DateInterval('P2D'))) {
                    break;
                }
            }

            return $out !== [] ? $out : array_filter([$this->startDate($component)]);
        } catch (\Throwable) {
            $start = $this->startDate($component);

            return $start !== null ? [$start] : [];
        }
    }

    private function isDateOnly(VEvent|VTodo $component): bool
    {
        $prop = $component->DTSTART ?? $component->DUE ?? null;

        return $prop instanceof IcsDateTime && ! $prop->hasTime();
    }

    private function startDate(VEvent|VTodo $component): ?DateTimeImmutable
    {
        $prop = $component->DTSTART ?? $component->DUE ?? null;
        if (! $prop instanceof IcsDateTime) {
            return null;
        }
        try {
            return DateTimeImmutable::createFromInterface($prop->getDateTime())->setTimezone(new DateTimeZone('UTC'));
        } catch (\Throwable) {
            return null;
        }
    }

    private function endDate(VEvent|VTodo $component, DateTimeImmutable $start): DateTimeImmutable
    {
        $duration = $component->DURATION ?? null;
        if ($duration !== null) {
            try {
                return $start->add($duration->getDateInterval());
            } catch (\Throwable $e) {
                Log::warning('Alert due scheduler could not apply DURATION; falling back to DTSTART.', [
                    'exception' => $e::class,
                    'message' => $e->getMessage(),
                ]);

                return $start;
            }
        }

        $prop = $component->DTEND ?? $component->DUE ?? null;
        if (! $prop instanceof IcsDateTime) {
            return $start;
        }
        try {
            return DateTimeImmutable::createFromInterface($prop->getDateTime())->setTimezone(new DateTimeZone('UTC'));
        } catch (\Throwable) {
            return $start;
        }
    }

    private function applyIcalDuration(DateTimeImmutable $anchor, string $offset): ?DateTimeImmutable
    {
        $negative = str_starts_with($offset, '-');
        $spec = ltrim($offset, '+-');
        if ($spec === '' || ! str_starts_with($spec, 'P')) {
            return null;
        }
        try {
            $interval = new DateInterval($spec);
        } catch (\Throwable) {
            return null;
        }

        return $negative ? $anchor->sub($interval) : $anchor->add($interval);
    }

    /**
     * @return list<string>
     */
    private function ownerUsernames(int $calendarId): array
    {
        $instances = CalendarInstance::query()
            ->where('calendarid', $calendarId)
            ->where('access', SharingPlugin::ACCESS_SHAREDOWNER)
            ->get(['principaluri']);
        $out = [];
        foreach ($instances as $instance) {
            $uri = (string) $instance->principaluri;
            if (str_starts_with($uri, 'principals/groups/')) {
                continue;
            }
            if (str_starts_with($uri, 'principals/')) {
                $out[] = substr($uri, strlen('principals/'));
            }
        }

        return array_values(array_unique($out));
    }

    private function summary(VCalendar $calendar): string
    {
        foreach (['VEVENT', 'VTODO'] as $name) {
            foreach ($calendar->select($name) as $comp) {
                if (isset($comp->SUMMARY)) {
                    return trim((string) $comp->SUMMARY->getValue());
                }
            }
        }

        return '';
    }
}
