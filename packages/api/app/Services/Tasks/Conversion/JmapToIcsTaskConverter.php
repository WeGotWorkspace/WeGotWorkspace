<?php

declare(strict_types=1);

namespace App\Services\Tasks\Conversion;

use App\Services\Calendars\Conversion\TimeZoneSupport;
use App\Services\VObject\ICalendarDateList;
use App\Services\VObject\ICalendarDateTime;
use App\Services\VObject\ICalendarRecurrence;
use App\Services\VObject\VObjectPayloadGuard;
use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\Component\VTodo;
use Sabre\VObject\Writer;

final class JmapToIcsTaskConverter
{
    public function __construct(
        private readonly VObjectPayloadGuard $guard = new VObjectPayloadGuard,
    ) {}

    /**
     * @param  array<string, mixed>  $task
     */
    public function icsFromTask(array $task, ?string $prodId = null): string
    {
        $calendar = new VCalendar([
            'VERSION' => '2.0',
            'PRODID' => $prodId ?? '-//WeGotWorkspace//Tasks API//EN',
        ]);

        $this->writeTaskSeries($calendar, $task);
        TimeZoneSupport::writeTimeZonesToCalendar($calendar, $task);

        return $this->writeCalendar($calendar);
    }

    /**
     * @param  array<string, mixed>  $task
     */
    public function upsertTaskInIcs(string $ics, array $task, ?string $targetUid = null): string
    {
        try {
            $calendar = $this->guard->readICalendar($ics, 'tasks');
        } catch (\Throwable) {
            $calendar = new VCalendar(['VERSION' => '2.0', 'PRODID' => '-//WeGotWorkspace//Tasks API//EN']);
        }

        $uid = is_string($task['uid'] ?? null) ? trim((string) $task['uid']) : '';
        $matchUid = $targetUid ?? $uid;

        if ($matchUid !== '') {
            $this->removeVtodoComponents($calendar, static fn (VTodo $existing): bool => isset($existing->UID)
                && (string) $existing->UID->getValue() === $matchUid);
        }

        $this->writeTaskSeries($calendar, $task);
        TimeZoneSupport::writeTimeZonesToCalendar($calendar, $task);

        return $this->writeCalendar($calendar);
    }

    /**
     * Remove a VTODO by uid from an .ics blob. Returns null when no VTODO remains.
     */
    public function removeTaskFromIcs(string $ics, string $uid): ?string
    {
        try {
            $calendar = $this->guard->readICalendar($ics, 'tasks');
        } catch (\Throwable) {
            return null;
        }

        $this->removeVtodoComponents($calendar, static fn (VTodo $existing): bool => isset($existing->UID)
            && (string) $existing->UID->getValue() === $uid);

        if ($calendar->select('VTODO') === []) {
            return null;
        }

        return $this->writeCalendar($calendar);
    }

    private function writeCalendar(VCalendar $calendar): string
    {
        $ics = Writer::write($calendar);
        $this->guard->assertIcsSize($ics, 'tasks');

        return $ics;
    }

    /**
     * @param  array<string, mixed>  $task
     */
    private function writeTaskSeries(VCalendar $calendar, array $task): void
    {
        $task = TaskConversionSupport::normalizeTaskMapKeys($task);
        $this->addTodoToCalendar($calendar, $task, includeRecurrence: true);

        foreach (TaskConversionSupport::writableRecurrenceOverrides($task) as $recurrenceId => $patch) {
            $overrideTask = TaskConversionSupport::mergeTaskPatch($task, $patch);
            // Assignees live on the master (#2172): the assignee guard only
            // checks the top-level map, so an override never writes participants.
            unset(
                $overrideTask['participants'],
                $overrideTask['relatedTo'],
                $overrideTask['recurrenceRules'],
                $overrideTask['recurrenceOverrides'],
                $overrideTask['excludedRecurrenceDates'],
            );
            $this->addTodoToCalendar($calendar, $overrideTask, includeRecurrence: false, recurrenceId: $recurrenceId);
        }
    }

    /**
     * @param  array<string, mixed>  $task
     */
    private function addTodoToCalendar(
        VCalendar $calendar,
        array $task,
        bool $includeRecurrence,
        ?string $recurrenceId = null,
    ): VTodo {
        $properties = [
            'UID' => (string) ($task['uid'] ?? ''),
        ];

        if (isset($task['title']) && is_string($task['title']) && trim($task['title']) !== '') {
            $properties['SUMMARY'] = trim($task['title']);
        }
        if (isset($task['description']) && is_string($task['description']) && trim($task['description']) !== '') {
            $properties['DESCRIPTION'] = trim($task['description']);
        }

        $status = TaskConversionSupport::statusFromWorkflow(
            is_string($task['workflowStatus'] ?? null) ? $task['workflowStatus'] : null
        );
        if ($status !== null) {
            $properties['STATUS'] = $status;
        }

        $class = TaskConversionSupport::classFromPrivacy(
            is_string($task['privacy'] ?? null) ? $task['privacy'] : null
        );
        if ($class !== null) {
            $properties['CLASS'] = $class;
        }

        if (isset($task['sequence']) && is_int($task['sequence']) && $task['sequence'] >= 0) {
            $properties['SEQUENCE'] = (string) $task['sequence'];
        }
        if (isset($task['priority']) && is_int($task['priority']) && $task['priority'] > 0) {
            $properties['PRIORITY'] = (string) max(1, min(9, $task['priority']));
        }
        if (isset($task['progress']) && is_int($task['progress'])) {
            $properties['PERCENT-COMPLETE'] = (string) max(0, min(100, $task['progress']));
        }

        if (isset($task['created']) && is_string($task['created']) && trim($task['created']) !== '') {
            $properties['CREATED'] = ICalendarDateTime::toIcs($task['created']);
        }
        if (isset($task['updated']) && is_string($task['updated']) && trim($task['updated']) !== '') {
            $properties['LAST-MODIFIED'] = ICalendarDateTime::toIcs($task['updated']);
        }

        $todo = $calendar->add('VTODO', $properties);
        if (! $todo instanceof VTodo) {
            throw new \InvalidArgumentException('Expected a VTODO component.');
        }

        if ($recurrenceId !== null) {
            // Written like DTSTART/DUE so an all-day override gets VALUE=DATE and a
            // zoned one its TZID (RT-T3, #1404).
            ICalendarDateTime::writeProperty(
                $todo,
                'RECURRENCE-ID',
                $recurrenceId,
                (bool) ($task['showWithoutTime'] ?? false) || preg_match('/^\d{4}-\d{2}-\d{2}$/', $recurrenceId) === 1,
                isset($task['timeZone']) && is_string($task['timeZone']) ? $task['timeZone'] : null,
            );
        }

        TaskConversionSupport::writeDateTimesToVtodo($todo, $task);

        if (isset($task['categories']) && is_array($task['categories']) && $task['categories'] !== []) {
            // A list, so each tag is its own value; one joined string would escape the commas
            // and read back as a single tag ("a\,b").
            $todo->add('CATEGORIES', array_values(array_map('strval', $task['categories'])));
        }

        if ($includeRecurrence) {
            $this->writeRecurrenceProperties($todo, $task);
        }

        if (isset($task['alerts']) && is_array($task['alerts']) && $task['alerts'] !== []) {
            TaskConversionSupport::writeValarmComponents($todo, $task['alerts']);
        }

        TaskConversionSupport::writeSortOrderToVtodo($todo, $task);
        TaskConversionSupport::writeParticipantsToVtodo($todo, $task);
        TaskRelatedTo::writeToVtodo($todo, $task);
        TaskConversionSupport::writeIcsPropsToVtodo($todo, $task);

        return $todo;
    }

    /**
     * @param  array<string, mixed>  $task
     */
    private function writeRecurrenceProperties(VTodo $todo, array $task): void
    {
        if (isset($task['recurrenceRules']) && is_array($task['recurrenceRules'])) {
            foreach ($task['recurrenceRules'] as $rule) {
                if (is_array($rule)) {
                    $todo->add('RRULE', ICalendarRecurrence::ruleToIcs($rule));
                }
            }
        }

        $excluded = TaskConversionSupport::excludedDatesFromRecurrenceOverrides($task);
        if ($excluded !== []) {
            $values = ICalendarDateList::toIcsValues($excluded);
            if ($values !== []) {
                $todo->add('EXDATE', implode(',', $values));
            }
        } elseif (isset($task['excludedRecurrenceDates']) && is_array($task['excludedRecurrenceDates']) && $task['excludedRecurrenceDates'] !== []) {
            $values = ICalendarDateList::toIcsValues(array_values($task['excludedRecurrenceDates']));
            if ($values !== []) {
                $todo->add('EXDATE', implode(',', $values));
            }
        }
    }

    /**
     * @param  callable(VTodo): bool  $matcher
     */
    private function removeVtodoComponents(VCalendar $calendar, callable $matcher): void
    {
        foreach ($calendar->select('VTODO') as $existing) {
            if ($existing instanceof VTodo && $matcher($existing)) {
                $calendar->remove($existing);
            }
        }
    }
}
