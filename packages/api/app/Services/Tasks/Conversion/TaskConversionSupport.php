<?php

declare(strict_types=1);

namespace App\Services\Tasks\Conversion;

use App\Services\Tasks\TaskParticipantDirectory;
use App\Services\VObject\ICalendarAlarmTrigger;
use App\Services\VObject\ICalendarDateTime;
use App\Services\VObject\VObjectScalar;
use Sabre\VObject\Component;
use Sabre\VObject\Component\VTodo;
use Sabre\VObject\Property;

/**
 * VTODO → JMAP Task field mapping helpers.
 */
final class TaskConversionSupport
{
    /** Keeps an assignee mapped to their account when their email changes (#2172). */
    public const USERNAME_PARAMETER = 'X-WGW-USERNAME';

    public const USER_ID_PREFIX = 'u:';

    public const EMAIL_ID_PREFIX = 'e:';

    /** @var array<string, string> */
    private const STATUS_TO_WORKFLOW = [
        'NEEDS-ACTION' => 'needs-action',
        'IN-PROCESS' => 'in-process',
        'COMPLETED' => 'completed',
        'CANCELLED' => 'cancelled',
    ];

    /** @var array<string, string> */
    private const WORKFLOW_TO_STATUS = [
        'needs-action' => 'NEEDS-ACTION',
        'in-process' => 'IN-PROCESS',
        'completed' => 'COMPLETED',
        'cancelled' => 'CANCELLED',
        'pending' => 'NEEDS-ACTION',
        'failed' => 'CANCELLED',
    ];

    /** @var array<string, string> */
    private const CLASS_TO_PRIVACY = [
        'PUBLIC' => 'public',
        'PRIVATE' => 'private',
        'CONFIDENTIAL' => 'secret',
    ];

    /** @var array<string, string> */
    private const PRIVACY_TO_CLASS = [
        'public' => 'PUBLIC',
        'private' => 'PRIVATE',
        'secret' => 'CONFIDENTIAL',
    ];

    /** @var list<string> */
    private const NULLABLE_FIELDS = [
        'description',
        'start',
        'due',
        'completed',
        'workflowStatus',
        'progress',
        'priority',
        'privacy',
        'showWithoutTime',
        'timeZone',
        'recurrenceRules',
        'excludedRecurrenceDates',
        'recurrenceOverrides',
        'alerts',
        'participants',
        'icsProps',
        'relatedTo',
    ];

    /**
     * Where a task's place among its siblings lives: the property Apple Reminders
     * writes, so a drag on the board and a drag in Reminders order the same list.
     * A whole number; a task without it (or with 0) has no stored place.
     */
    public const SORT_ORDER_PROPERTY = 'X-APPLE-SORT-ORDER';

    /** @var list<string> */
    private const KNOWN_VTODO_PROPERTIES = [
        'UID', 'SUMMARY', 'DESCRIPTION', 'DTSTART', 'DUE', 'COMPLETED', 'STATUS',
        'PERCENT-COMPLETE', 'PRIORITY', 'CATEGORIES', 'CLASS', 'CREATED', 'LAST-MODIFIED',
        'RRULE', 'EXDATE', 'RECURRENCE-ID', 'ORGANIZER', 'ATTENDEE', 'DTSTAMP', 'SEQUENCE',
        TaskRelatedTo::PROPERTY, self::SORT_ORDER_PROPERTY,
    ];

    /** The stored place of a VTODO: a non-negative whole number, else 0 (none). */
    public static function sortOrderFromVtodo(VTodo $todo): int
    {
        $property = $todo->select(self::SORT_ORDER_PROPERTY)[0] ?? null;
        if ($property === null) {
            return 0;
        }
        $value = trim((string) $property->getValue());

        return preg_match('/^\d{1,15}$/', $value) === 1 ? (int) $value : 0;
    }

    /** @param array<string, mixed> $task */
    public static function writeSortOrderToVtodo(VTodo $todo, array $task): void
    {
        $order = $task['sortOrder'] ?? null;
        if (is_int($order) && $order > 0) {
            $todo->add(self::SORT_ORDER_PROPERTY, (string) $order);
        }
    }

    public static function workflowFromStatus(?string $status): ?string
    {
        if ($status === null || trim($status) === '') {
            return null;
        }

        return self::STATUS_TO_WORKFLOW[strtoupper(trim($status))] ?? 'needs-action';
    }

    public static function statusFromWorkflow(?string $workflowStatus): ?string
    {
        if ($workflowStatus === null || trim($workflowStatus) === '') {
            return null;
        }

        return self::WORKFLOW_TO_STATUS[strtolower(trim($workflowStatus))] ?? 'NEEDS-ACTION';
    }

    public static function privacyFromClass(?string $class): ?string
    {
        if ($class === null || trim($class) === '') {
            return null;
        }

        return self::CLASS_TO_PRIVACY[strtoupper(trim($class))] ?? 'public';
    }

    public static function classFromPrivacy(?string $privacy): ?string
    {
        if ($privacy === null || trim($privacy) === '') {
            return null;
        }

        return self::PRIVACY_TO_CLASS[strtolower(trim($privacy))] ?? 'PUBLIC';
    }

    /**
     * @param  array<string, mixed>  $existing
     * @param  array<string, mixed>  $patch
     * @return array<string, mixed>
     */
    public static function mergeTaskPatch(array $existing, array $patch): array
    {
        $merged = $existing;
        foreach ($patch as $key => $value) {
            if ($value === null && in_array($key, self::NULLABLE_FIELDS, true)) {
                $merged[$key] = null;

                continue;
            }
            if (in_array($key, ['recurrenceOverrides', 'alerts', 'participants'], true)
                && is_array($value)
                && isset($merged[$key])
                && is_array($merged[$key])) {
                // JSON merge patch per entry: a null entry removes it (one alarm of several).
                $merged[$key] = array_filter(
                    array_replace($merged[$key], $value),
                    static fn (mixed $entry): bool => $entry !== null,
                );

                continue;
            }
            if ($key === 'icsProps' && is_array($value) && isset($merged[$key]) && is_array($merged[$key])) {
                $merged[$key] = array_replace($merged[$key], $value);

                continue;
            }
            $merged[$key] = $value;
        }

        return $merged;
    }

    /**
     * @param  array<string, mixed>  $task
     * @return array<string, mixed>
     */
    public static function normalizeTaskMapKeys(array $task): array
    {
        if (! isset($task['@type']) || ! is_string($task['@type'])) {
            $task['@type'] = 'Task';
        }

        foreach (['alerts', 'participants'] as $mapKey) {
            if (! isset($task[$mapKey]) || ! is_array($task[$mapKey])) {
                continue;
            }
            $normalized = [];
            foreach ($task[$mapKey] as $id => $entry) {
                if (! is_array($entry)) {
                    continue;
                }
                if (! isset($entry['@type'])) {
                    $entry['@type'] = match ($mapKey) {
                        'participants' => 'Participant',
                        default => 'Alert',
                    };
                }
                $normalized[(string) $id] = $entry;
            }
            if ($normalized !== []) {
                $task[$mapKey] = $normalized;
            } else {
                unset($task[$mapKey]);
            }
        }

        return $task;
    }

    /**
     * @param  array<string, mixed>  $task
     */
    public static function applyDateTimesFromVtodo(VTodo $todo, array &$task): void
    {
        $showWithoutTime = false;
        $timeZone = null;

        if (isset($todo->DTSTART)) {
            $start = ICalendarDateTime::fromProperty($todo->DTSTART);
            $task['start'] = $start['value'];
            $showWithoutTime = $start['showWithoutTime'];
            $timeZone = $start['timeZone'];
        }

        if (isset($todo->DUE)) {
            $due = ICalendarDateTime::fromProperty($todo->DUE);
            $task['due'] = $due['value'];
            $showWithoutTime = $showWithoutTime || $due['showWithoutTime'];
            $timeZone ??= $due['timeZone'];
        }

        if ($showWithoutTime) {
            $task['showWithoutTime'] = true;
        }

        // UTC times (`...Z`, no TZID) are JSCalendar wall time in "UTC", as the writer
        // reads it back; otherwise a picked UTC zone would come back as floating. The
        // zone is shared by start and due, so only when every time is UTC: a floating
        // start next to a UTC due stays floating, and the due keeps its `Z`.
        if (($timeZone === null || $timeZone === '') && ! $showWithoutTime) {
            $times = array_filter(
                [$task['start'] ?? null, $task['due'] ?? null],
                static fn (mixed $value): bool => is_string($value),
            );
            $allUtc = $times !== []
                && array_filter($times, static fn (string $value): bool => ! str_ends_with($value, 'Z')) === [];
            if ($allUtc) {
                foreach (['start', 'due'] as $field) {
                    if (isset($task[$field]) && is_string($task[$field])) {
                        $task[$field] = substr($task[$field], 0, -1);
                    }
                }
                $timeZone = 'UTC';
            }
        }

        if ($timeZone !== null && $timeZone !== '') {
            $task['timeZone'] = $timeZone;
        }

        if (isset($todo->SEQUENCE)) {
            $task['sequence'] = max(0, (int) $todo->SEQUENCE->getValue());
        }

        if (isset($todo->COMPLETED)) {
            $task['completed'] = self::formatCompletedUtc((string) $todo->COMPLETED->getValue());
        }
    }

    /**
     * @param  array<string, mixed>  $task
     */
    public static function writeDateTimesToVtodo(VTodo $todo, array $task): void
    {
        $showWithoutTime = (bool) ($task['showWithoutTime'] ?? false);
        $timeZone = isset($task['timeZone']) && is_string($task['timeZone']) ? $task['timeZone'] : null;

        if (isset($task['start']) && is_string($task['start']) && trim($task['start']) !== '') {
            ICalendarDateTime::writeProperty(
                $todo,
                'DTSTART',
                $task['start'],
                $showWithoutTime,
                $timeZone,
            );
        }

        if (isset($task['due']) && is_string($task['due']) && trim($task['due']) !== '') {
            ICalendarDateTime::writeProperty(
                $todo,
                'DUE',
                $task['due'],
                $showWithoutTime,
                $timeZone,
            );
        }

        if (isset($task['completed']) && is_string($task['completed']) && trim($task['completed']) !== '') {
            $todo->add('COMPLETED', self::completedToIcs($task['completed']));
        }
    }

    /**
     * Participant ids are stable per person (#2172): `org` for ORGANIZER,
     * `u:<username>` for an ATTENDEE that carries {@see self::USERNAME_PARAMETER},
     * otherwise `e:<lowercased address>`. {@see TaskParticipantDirectory}
     * turns an `e:` id whose address belongs to a user into that user's `u:` id.
     * The same person written twice reads as one entry, from the first line.
     *
     * @return array<string, mixed>
     */
    public static function participantsFromVtodo(VTodo $todo): array
    {
        $participants = [];

        if (isset($todo->ORGANIZER)) {
            $participants['org'] = [
                '@type' => 'Participant',
                'name' => self::participantNameFromProperty($todo->ORGANIZER),
                'email' => self::emailFromCalAddress((string) $todo->ORGANIZER->getValue()),
                'roles' => ['owner'],
            ];
        }

        foreach ($todo->select('ATTENDEE') as $attendee) {
            if (! $attendee instanceof Property) {
                continue;
            }
            $email = self::emailFromCalAddress((string) $attendee->getValue());
            $username = isset($attendee[self::USERNAME_PARAMETER])
                ? strtolower(trim(VObjectScalar::string($attendee[self::USERNAME_PARAMETER])))
                : '';
            $id = $username !== '' ? self::USER_ID_PREFIX.$username : self::EMAIL_ID_PREFIX.strtolower((string) $email);
            if ($id === self::EMAIL_ID_PREFIX || isset($participants[$id])) {
                continue;
            }
            $partstat = isset($attendee['PARTSTAT']) ? strtolower(VObjectScalar::string($attendee['PARTSTAT'])) : null;
            $entry = [
                '@type' => 'Participant',
                'name' => self::participantNameFromProperty($attendee),
                'email' => $email,
                'roles' => ['attendee'],
                'username' => $username !== '' ? $username : null,
            ];
            if ($partstat !== null && $partstat !== '') {
                $entry['participationStatus'] = $partstat;
            }
            $participants[$id] = $entry;
        }

        return $participants;
    }

    /** The username in a `u:` participant id, or null for any other id. */
    public static function usernameFromParticipantId(string $id): ?string
    {
        if (! str_starts_with($id, self::USER_ID_PREFIX)) {
            return null;
        }
        $username = strtolower(trim(substr($id, strlen(self::USER_ID_PREFIX))));

        return $username !== '' ? $username : null;
    }

    /**
     * @param  array<string, mixed>  $entry
     */
    public static function isOwnerParticipant(array $entry): bool
    {
        $roles = $entry['roles'] ?? [];

        return is_array($roles) && in_array('owner', $roles, true);
    }

    /**
     * An assignee the app knows as a user is written in one fixed form, so a
     * reread renders the same line and the in-place patch keeps it (#2172).
     *
     * @param  array<string, mixed>  $task
     */
    public static function writeParticipantsToVtodo(VTodo $todo, array $task): void
    {
        $participants = $task['participants'] ?? null;
        if (! is_array($participants)) {
            return;
        }

        foreach ($participants as $id => $entry) {
            if (! is_array($entry)) {
                continue;
            }
            $email = $entry['email'] ?? null;
            if (! is_string($email) || trim($email) === '') {
                continue;
            }
            $params = ['CN' => $entry['name'] ?? $email];
            $address = str_starts_with($email, 'mailto:') ? $email : 'mailto:'.$email;

            if (self::isOwnerParticipant($entry)) {
                $todo->add('ORGANIZER', $address, $params);

                continue;
            }

            $username = self::usernameFromParticipantId((string) $id);
            if ($username !== null) {
                $params['CUTYPE'] = 'INDIVIDUAL';
                $params['ROLE'] = 'REQ-PARTICIPANT';
            }
            $status = isset($entry['participationStatus']) && is_string($entry['participationStatus'])
                ? $entry['participationStatus']
                : ($username !== null ? 'needs-action' : null);
            if ($status !== null) {
                $params['PARTSTAT'] = strtoupper($status);
            }
            if ($username !== null) {
                $params[self::USERNAME_PARAMETER] = $username;
            }
            $todo->add('ATTENDEE', $address, $params);
        }
    }

    /**
     * @return array<string, string>
     */
    public static function icsPropsFromVtodo(VTodo $todo): array
    {
        $props = [];
        foreach ($todo->children() as $child) {
            if (! $child instanceof Property) {
                continue;
            }
            $name = strtoupper($child->name);
            if (in_array($name, self::KNOWN_VTODO_PROPERTIES, true)) {
                // A place that does not parse has no field to live in: keep the client's line.
                if ($name !== self::SORT_ORDER_PROPERTY || self::sortOrderFromVtodo($todo) > 0) {
                    continue;
                }
            }
            $props[$name] = trim((string) $child->getValue());
        }

        return $props;
    }

    /**
     * @param  array<string, mixed>  $task
     */
    public static function writeIcsPropsToVtodo(VTodo $todo, array $task): void
    {
        $props = $task['icsProps'] ?? null;
        if (! is_array($props)) {
            return;
        }

        foreach ($props as $name => $value) {
            if (! is_string($name) || ! is_string($value) || trim($value) === '') {
                continue;
            }
            $name = strtoupper($name);
            // Names Sabre would split on "." or ";" can still serialize as a mapped property.
            if (preg_match('/^[A-Z0-9-]+$/', $name) !== 1) {
                continue;
            }
            // Mapped properties have their own fields (and guards); icsProps only carries the rest.
            if (in_array($name, self::KNOWN_VTODO_PROPERTIES, true)) {
                // Only an unparsed sort order rides in icsProps, and only when none was written.
                if ($name !== self::SORT_ORDER_PROPERTY || $todo->select(self::SORT_ORDER_PROPERTY) !== []) {
                    continue;
                }
            }
            // Non-text value types write a raw line break, which the parser reads as its own property.
            if (strpbrk($value, "\r\n") !== false) {
                continue;
            }
            $todo->add($name, $value);
        }
    }

    public static function formatCompletedUtc(?string $value): ?string
    {
        if ($value === null || trim($value) === '') {
            return null;
        }

        $normalized = ICalendarDateTime::toJmap(trim($value));
        if (str_ends_with($normalized, 'Z')) {
            return $normalized;
        }

        $dt = new \DateTimeImmutable($normalized);

        return $dt->setTimezone(new \DateTimeZone('UTC'))->format('Y-m-d\TH:i:s\Z');
    }

    public static function completedToIcs(string $value): string
    {
        $utc = self::formatCompletedUtc($value);

        return ICalendarDateTime::toIcs($utc ?? $value);
    }

    /**
     * @return array<string, mixed>
     */
    public static function recurrenceOverrideFromVtodo(VTodo $todo): array
    {
        $override = [];

        if (isset($todo->SUMMARY)) {
            $title = trim((string) $todo->SUMMARY->getValue());
            if ($title !== '') {
                $override['title'] = $title;
            }
        }
        if (isset($todo->DESCRIPTION)) {
            $description = trim((string) $todo->DESCRIPTION->getValue());
            if ($description !== '') {
                $override['description'] = $description;
            }
        }
        if (isset($todo->DTSTART)) {
            $start = ICalendarDateTime::fromProperty($todo->DTSTART);
            $override['start'] = $start['value'];
            if ($start['showWithoutTime']) {
                $override['showWithoutTime'] = true;
            }
            if ($start['timeZone'] !== null && $start['timeZone'] !== '') {
                $override['timeZone'] = $start['timeZone'];
            }
        }
        if (isset($todo->DUE)) {
            $due = ICalendarDateTime::fromProperty($todo->DUE);
            $override['due'] = $due['value'];
            if ($due['showWithoutTime']) {
                $override['showWithoutTime'] = true;
            }
            if ($due['timeZone'] !== null && $due['timeZone'] !== '') {
                $override['timeZone'] = $due['timeZone'];
            }
        }
        if (isset($todo->COMPLETED)) {
            $override['completed'] = self::formatCompletedUtc((string) $todo->COMPLETED->getValue());
        }

        $status = isset($todo->STATUS) ? strtoupper(trim((string) $todo->STATUS->getValue())) : null;
        if ($status === 'CANCELLED') {
            $override['excluded'] = true;
        } elseif ($status !== null && $status !== '') {
            $override['workflowStatus'] = self::workflowFromStatus($status);
        }

        if (isset($todo->{'PERCENT-COMPLETE'})) {
            $override['progress'] = (int) $todo->{'PERCENT-COMPLETE'}->getValue();
        }

        return $override;
    }

    /**
     * @param  array<string, mixed>  $task
     * @return list<string>
     */
    public static function excludedDatesFromRecurrenceOverrides(array $task): array
    {
        $overrides = $task['recurrenceOverrides'] ?? null;
        if (! is_array($overrides)) {
            return [];
        }

        $excluded = is_array($task['excludedRecurrenceDates'] ?? null)
            ? $task['excludedRecurrenceDates']
            : [];

        foreach ($overrides as $recurrenceId => $patch) {
            if (! is_string($recurrenceId) || ! is_array($patch)) {
                continue;
            }
            if (($patch['excluded'] ?? false) === true) {
                $excluded[] = $recurrenceId;
            }
        }

        return array_values(array_unique($excluded));
    }

    /**
     * @param  array<string, mixed>  $task
     * @return array<string, mixed>
     */
    public static function writableRecurrenceOverrides(array $task): array
    {
        $overrides = $task['recurrenceOverrides'] ?? null;
        if (! is_array($overrides)) {
            return [];
        }

        $writable = [];
        foreach ($overrides as $recurrenceId => $patch) {
            if (! is_string($recurrenceId) || ! is_array($patch)) {
                continue;
            }
            if (($patch['excluded'] ?? false) === true) {
                continue;
            }
            $writable[$recurrenceId] = $patch;
        }

        return $writable;
    }

    /**
     * @return array<string, mixed>|null
     */
    public static function alertFromValarm(Component $valarm): ?array
    {
        $parsed = ICalendarAlarmTrigger::fromValarm($valarm);
        if ($parsed === null) {
            return null;
        }

        $trigger = $parsed['kind'] === 'absolute'
            ? [
                '@type' => 'AbsoluteTrigger',
                'when' => $parsed['when'],
            ]
            : [
                '@type' => 'OffsetTrigger',
                'offset' => $parsed['offset'],
                'relativeTo' => $parsed['relatedTo'],
            ];

        $alert = [
            '@type' => 'Alert',
            'trigger' => $trigger,
        ];

        if (isset($valarm->ACTION)) {
            $action = strtolower(trim((string) $valarm->ACTION->getValue()));
            if (in_array($action, ['display', 'email'], true)) {
                $alert['action'] = $action;
            }
        }

        if (isset($valarm->ACKNOWLEDGED)) {
            $alert['acknowledged'] = ICalendarDateTime::fromProperty($valarm->ACKNOWLEDGED)['value'];
        }

        return $alert;
    }

    /**
     * @param  array<string, mixed>  $alerts
     */
    public static function writeValarmComponents(Component $parent, array $alerts): void
    {
        foreach ($alerts as $entry) {
            if (! is_array($entry)) {
                continue;
            }

            $trigger = $entry['trigger'] ?? null;
            if (! is_array($trigger)) {
                continue;
            }

            $parts = ICalendarAlarmTrigger::toIcsParts($trigger);
            if ($parts === null) {
                continue;
            }

            $valarm = $parent->add('VALARM');
            $action = isset($entry['action']) && is_string($entry['action'])
                ? strtoupper($entry['action'])
                : 'DISPLAY';
            $valarm->add('ACTION', $action);
            $valarm->add('TRIGGER', $parts['value'], $parts['params']);
            // RFC 5545 §3.6.6: a DISPLAY alarm requires DESCRIPTION (RT-T6, #1408).
            if ($action === 'DISPLAY') {
                $description = isset($entry['description']) && is_string($entry['description']) && trim($entry['description']) !== ''
                    ? trim($entry['description'])
                    : 'Reminder';
                $valarm->add('DESCRIPTION', $description);
            }

            if (isset($entry['acknowledged']) && is_string($entry['acknowledged']) && trim($entry['acknowledged']) !== '') {
                $valarm->add('ACKNOWLEDGED', ICalendarDateTime::toIcs($entry['acknowledged']));
            }
        }
    }

    private static function participantNameFromProperty(Property $property): ?string
    {
        if (isset($property['CN'])) {
            $name = trim(VObjectScalar::string($property['CN']));
            if ($name !== '') {
                return $name;
            }
        }

        return null;
    }

    private static function emailFromCalAddress(string $value): ?string
    {
        $value = trim($value);
        if (str_starts_with(strtolower($value), 'mailto:')) {
            return substr($value, 7);
        }

        return $value !== '' ? $value : null;
    }
}
