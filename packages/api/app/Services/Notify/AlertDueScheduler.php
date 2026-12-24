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
    private const BATCH = 200;

    /** Most occurrences of one series walked to find its next alarm. */
    private const WALK_LIMIT = 1000;

    public function __construct(
        private readonly EventDispatch $events,
        private readonly CalendarEventExpansionService $expansion,
        private readonly CalendarObjectFacts $facts = new CalendarObjectFacts(new CalendarMeetLinkHref),
        private readonly AlarmChecks $checks = new AlarmChecks(new CalendarObjectFacts(new CalendarMeetLinkHref)),
    ) {}

    /**
     * Fires the alarms in the window (now - 90 s, now + 30 s]. Reads only
     * objects whose next alarm is at or before the window's end, and objects
     * written since they were last read, however many have an alarm (#3068).
     */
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
        $this->eachObjectToRead($windowEnd->getTimestamp(), function (CalendarObject $object) use (&$fired, $windowStart, $windowEnd): void {
            $fired += $this->read($object, $windowStart, $windowEnd, true);
        });

        return $fired;
    }

    /**
     * Works out the next alarm of every alarmed object written since it was
     * last read, without firing anything. The migration that adds the table
     * runs it, so the first scan has no backlog.
     *
     * @return int how many objects were read
     */
    public function plan(?DateTimeImmutable $now = null): int
    {
        $now = $now ?? new DateTimeImmutable('now', new DateTimeZone('UTC'));
        $windowStart = $now->sub(new DateInterval('PT90S'));
        $windowEnd = $now->add(new DateInterval('PT30S'));
        $read = 0;

        $this->facts->refresh();
        $this->eachObjectToRead(null, function (CalendarObject $object) use (&$read, $windowStart, $windowEnd): void {
            $this->read($object, $windowStart, $windowEnd, false);
            $read++;
        });

        return $read;
    }

    /**
     * @param  callable(CalendarObject): void  $visit
     */
    private function eachObjectToRead(?int $dueBy, callable $visit): void
    {
        $checks = $this->checks;
        $afterId = 0;
        while (true) {
            $ids = $checks->toRead($dueBy, $afterId, self::BATCH);
            if ($ids === []) {
                return;
            }
            foreach (CalendarObject::query()->whereIn('id', $ids)->orderBy('id')->get() as $object) {
                $visit($object);
            }
            $afterId = max($ids);
        }
    }

    /**
     * Fires the object's alarms in the window when `$fire` is set, then
     * records when its next alarm after the window's start is due. An alarm
     * in the window stays due until the window has passed it, as before:
     * each one is seen by two scans and fired once (the event id dedupes).
     */
    private function read(
        CalendarObject $object,
        DateTimeImmutable $windowStart,
        DateTimeImmutable $windowEnd,
        bool $fire,
    ): int {
        $id = (int) $object->id;
        $etag = is_string($object->etag) ? $object->etag : '';
        $raw = $object->calendardata;
        if (! is_string($raw)) {
            Log::error('Skipping calendar object with null calendardata.', [
                'id' => $object->id,
                'uri' => $object->uri,
            ]);
        }
        $parsed = null;
        if (is_string($raw) && $raw !== '') {
            try {
                $read = Reader::read($raw);
                $parsed = $read instanceof VCalendar ? $read : null;
            } catch (\Throwable) {
                $parsed = null;
            }
        }
        if ($parsed === null) {
            // Looked at again a day later: data that cannot be read now
            // (a key not yet available, say) may be readable then.
            $this->checks->record($id, $etag, $windowStart->modify('+1 day')->getTimestamp());

            return 0;
        }

        $components = [];
        foreach ($parsed->select('VEVENT') as $vevent) {
            if ($vevent instanceof VEvent) {
                $components[] = $vevent;
            }
        }
        foreach ($parsed->select('VTODO') as $vtodo) {
            if ($vtodo instanceof VTodo) {
                $components[] = $vtodo;
            }
        }

        $fired = 0;
        $owners = $fire ? $this->ownerUsernames((int) $object->calendarid) : [];
        if ($owners !== []) {
            $domain = ((string) $object->componenttype) === 'VTODO' ? 'tasks' : 'calendar';
            $navigate = $domain === 'tasks' ? '/tasks' : '/calendar';
            $uid = (string) $object->uid;
            $summary = $this->summary($parsed);
            $scope = app(NotificationProjects::class)->scopeForCollection((int) $object->calendarid);
            foreach ($components as $component) {
                $fired += $this->fireAlarmsForComponent(
                    $component,
                    $owners,
                    $domain,
                    $uid,
                    $navigate,
                    $summary,
                    $scope,
                    $windowStart,
                    $windowEnd,
                );
            }
        }

        $next = null;
        foreach ($components as $component) {
            $at = $this->nextTrigger($component, $windowStart);
            if ($at !== null && ($next === null || $at < $next)) {
                $next = $at;
            }
        }
        $this->checks->record($id, $etag, $next?->getTimestamp());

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
    ): int {
        $fired = 0;
        foreach ($this->triggersBetween($component, $windowStart, $windowEnd) as [$occurrenceStart, $alarmIndex, $parsed]) {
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

        return $fired;
    }

    /**
     * The display and audio alarms of a component, numbered by their place
     * among all its VALARMs (the number is part of the dedupe key).
     *
     * @return list<array{index: int, trigger: array{kind: string, offset?: string, relatedTo?: string, when?: string}}>
     */
    private function alarms(VEvent|VTodo $component): array
    {
        $out = [];
        $index = 0;
        foreach ($component->select('VALARM') as $valarm) {
            $index++;
            $action = isset($valarm->ACTION) ? strtoupper(trim((string) $valarm->ACTION->getValue())) : 'DISPLAY';
            if ($action !== 'DISPLAY' && $action !== 'AUDIO') {
                continue;
            }
            $trigger = ICalendarAlarmTrigger::fromValarm($valarm);
            if ($trigger !== null) {
                $out[] = ['index' => $index, 'trigger' => $trigger];
            }
        }

        return $out;
    }

    /**
     * The alarms that trigger in [$from, $to], with the start of the
     * occurrence each belongs to. An absolute alarm belongs to the first
     * occurrence.
     *
     * @return list<array{0: DateTimeImmutable, 1: int, 2: array{kind: string, offset?: string, relatedTo?: string, when?: string}}>
     */
    private function triggersBetween(VEvent|VTodo $component, DateTimeImmutable $from, DateTimeImmutable $to): array
    {
        $start = $this->startDate($component);
        if ($start === null) {
            return [];
        }
        $out = [];
        foreach ($this->alarms($component) as $alarm) {
            if ($alarm['trigger']['kind'] === 'absolute') {
                $at = $this->triggerAt($alarm['trigger'], $component, $start);
                if ($at !== null && $at >= $from && $at <= $to) {
                    $out[] = [$start, $alarm['index'], $alarm['trigger']];
                }

                continue;
            }
            $reach = $this->reach($alarm['trigger'], $component, $start);
            if ($reach === null) {
                continue;
            }
            [$delta, $slack] = $reach;
            $last = $to->getTimestamp() - $delta + $slack;
            $this->walk($component, $from->modify(sprintf('%+d seconds', -$delta - $slack)), function (DateTimeImmutable $occurrence) use ($alarm, $component, $from, $to, $last, &$out): bool {
                if ($occurrence->getTimestamp() > $last) {
                    return false;
                }
                $at = $this->triggerAt($alarm['trigger'], $component, $occurrence);
                if ($at !== null && $at >= $from && $at <= $to) {
                    $out[] = [$occurrence, $alarm['index'], $alarm['trigger']];
                }

                return true;
            });
        }

        return $out;
    }

    /**
     * The first alarm of the component that triggers after `$after`, or null
     * when none is left. A series too dense to walk to its next alarm is
     * looked at again a day later.
     */
    private function nextTrigger(VEvent|VTodo $component, DateTimeImmutable $after): ?DateTimeImmutable
    {
        $start = $this->startDate($component);
        if ($start === null) {
            return null;
        }
        $best = null;
        $incomplete = false;
        foreach ($this->alarms($component) as $alarm) {
            if ($alarm['trigger']['kind'] === 'absolute') {
                $at = $this->triggerAt($alarm['trigger'], $component, $start);
                if ($at !== null && $at > $after && ($best === null || $at < $best)) {
                    $best = $at;
                }

                continue;
            }
            $reach = $this->reach($alarm['trigger'], $component, $start);
            if ($reach === null) {
                continue;
            }
            [$delta, $slack] = $reach;
            $found = null;
            $walked = $this->walk($component, $after->modify(sprintf('%+d seconds', -$delta - $slack)), function (DateTimeImmutable $occurrence) use ($alarm, $component, $after, $delta, $slack, &$found): bool {
                if ($found !== null && $occurrence->getTimestamp() + $delta - $slack > $found->getTimestamp()) {
                    return false;
                }
                $at = $this->triggerAt($alarm['trigger'], $component, $occurrence);
                if ($at !== null && $at > $after && ($found === null || $at < $found)) {
                    $found = $at;
                }

                return true;
            });
            $incomplete = $incomplete || ! $walked;
            if ($found !== null && ($best === null || $found < $best)) {
                $best = $found;
            }
        }
        if ($incomplete) {
            $later = $after->modify('+1 day');

            return $best !== null && $best < $later ? $best : $later;
        }

        return $best;
    }

    /**
     * Where a relative alarm falls from its occurrence's start, in seconds
     * (negative before it), and how far that can drift between occurrences:
     * a month or year offset is not a fixed number of seconds.
     *
     * @param  array{kind: string, offset?: string, relatedTo?: string, when?: string}  $trigger
     * @return array{0: int, 1: int}|null
     */
    private function reach(array $trigger, VEvent|VTodo $component, DateTimeImmutable $start): ?array
    {
        $at = $this->triggerAt($trigger, $component, $start);
        if ($at === null) {
            return null;
        }
        $datePart = explode('T', ltrim($trigger['offset'] ?? '', '+-'), 2)[0];
        $slack = preg_match('/[YM]/', $datePart) === 1 ? 4 * 86400 : 0;

        return [$at->getTimestamp() - $start->getTimestamp(), $slack];
    }

    /**
     * Visits the component's occurrence starts in order, from the first that
     * ends at or after `$from`, until `$visit` returns false or none is left.
     *
     * @param  callable(DateTimeImmutable): bool  $visit
     * @return bool false when it stopped before the series ended: at
     *              WALK_LIMIT occurrences, or when the series could not be expanded
     */
    private function walk(VEvent|VTodo $component, DateTimeImmutable $from, callable $visit): bool
    {
        $start = $this->startDate($component);
        if ($start === null) {
            return true;
        }
        if (! isset($component->RRULE) && ! isset($component->RDATE)) {
            $visit($start);

            return true;
        }
        $visited = false;
        try {
            $anchored = $this->expansion->anchorNearWindow([clone $component], $from)[0];
            // An array: the iterator takes a VTODO only that way.
            $iterator = new EventIterator([$anchored], null, new DateTimeZone('UTC'));
            // fastForward() drops occurrences that end at or before its
            // argument; one second earlier keeps those ending at `$from`.
            $iterator->fastForward($from->modify('-1 second'));
            for ($walked = 0; $iterator->valid(); $walked++) {
                if ($walked >= self::WALK_LIMIT) {
                    return false;
                }
                $occurrence = DateTimeImmutable::createFromInterface($iterator->getDtStart())->setTimezone(new DateTimeZone('UTC'));
                $visited = true;
                if ($visit($occurrence) === false) {
                    return true;
                }
                $iterator->next();
            }

            return true;
        } catch (\Throwable) {
            // Sabre stops a series past its instance cap, or one it cannot
            // expand: incomplete, so the next alarm is looked for again later.
            if (! $visited) {
                $visit($start);
            }

            return false;
        }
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
            $end = DateTimeImmutable::createFromInterface($prop->getDateTime())->setTimezone(new DateTimeZone('UTC'));
        } catch (\Throwable) {
            return $start;
        }
        // A later occurrence of a series ends as long after its own start as
        // the first one does.
        $first = $this->startDate($component);

        return $first === null || $first == $start
            ? $end
            : $start->modify(sprintf('%+d seconds', $end->getTimestamp() - $first->getTimestamp()));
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
