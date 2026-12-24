<?php

declare(strict_types=1);

namespace App\Services\Calendars;

use App\Models\CalendarInstance;
use Sabre\DAV\Sharing\Plugin as SharingPlugin;
use Sabre\VObject\Component;
use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\ITip\Broker;
use Sabre\VObject\Property;
use Sabre\VObject\Reader;

/**
 * "Show as" on an invitee's own copy of an event (#1907, revision 2026-12-12).
 *
 * Team availability counts "Show as" per copy, nothing else. A Team event
 * usually starts Free, so the invitee's copy arrives Free as well. Two rules
 * make an accepted invite count for the person who accepted it:
 *
 * - Accepting sets your own copy Busy: when your PARTSTAT on a copy in your own
 *   personal calendar turns ACCEPTED, that VEVENT gets TRANSP:OPAQUE. Only the
 *   component whose PARTSTAT changed; never the organizer's event, a Team
 *   calendar or a calendar shared to you. Declining, tentative and needs-action
 *   leave TRANSP as it is.
 * - After you accept, "Show as" on your copy is yours: an organizer update
 *   (iTIP REQUEST) to a copy you accepted keeps the copy's TRANSP instead of
 *   taking the organizer's. Before you answer, the copy follows the organizer.
 */
final class CalendarInviteShowAs
{
    public function __construct(
        private readonly CalendarPrincipalAddresses $addresses,
    ) {}

    /**
     * Whether `$instance` is `$username`'s own personal calendar (not a Team
     * calendar and not a calendar shared to them).
     */
    public static function isOwnPersonalCalendar(string $username, CalendarInstance $instance): bool
    {
        $access = $instance->getAttribute('access');

        return (string) $instance->principaluri === 'principals/'.$username
            && ($access === null || (int) $access === SharingPlugin::ACCESS_SHAREDOWNER);
    }

    /**
     * `$newIcs` with TRANSP:OPAQUE on each VEVENT whose PARTSTAT for `$username`
     * turned ACCEPTED compared with `$oldIcs`; null when nothing changes. The
     * caller checks that the object is in `$username`'s own personal calendar.
     */
    public function stampAccepted(string $username, ?string $oldIcs, string $newIcs): ?string
    {
        if (stripos($newIcs, 'ACCEPTED') === false) {
            return null;
        }
        $new = self::read($newIcs);
        if ($new === null) {
            return null;
        }
        $old = $oldIcs !== null ? self::read($oldIcs) : null;
        $own = $this->ownAddresses($username);
        if ($own === []) {
            return null;
        }

        $changed = false;
        foreach ($new->select('VEVENT') as $event) {
            if (! $event instanceof Component || $this->isNotInviteCopy($event, $own)
                || $this->ownPartstat($event, $own) !== 'ACCEPTED') {
                continue;
            }
            $before = $old !== null ? self::matching($old, $event) : null;
            if ($before !== null && $this->ownPartstat($before, $own) === 'ACCEPTED') {
                continue;
            }
            $transp = $event->select('TRANSP')[0] ?? null;
            // No TRANSP is already Busy (RFC 5545 default OPAQUE): nothing to stamp.
            if (! $transp instanceof Property || strtoupper(trim((string) $transp->getValue())) === 'OPAQUE') {
                continue;
            }
            $event->remove('TRANSP');
            $event->add('TRANSP', 'OPAQUE');
            $changed = true;
        }

        return $changed ? $new->serialize() : null;
    }

    /** iTIP broker for local delivery that applies {@see keepAcceptedShowAs()}. */
    public function broker(): Broker
    {
        return new InviteCopyBroker($this);
    }

    /**
     * After an organizer REQUEST replaced `$existing` (the recipient's copy)
     * with `$updated`, put the copy's own TRANSP back on each VEVENT that the
     * recipient had accepted. Changes `$updated` in place.
     *
     * @param  list<string>  $recipientAddresses  `mailto:` addresses of the recipient
     */
    public function keepAcceptedShowAs(VCalendar $updated, ?VCalendar $existing, array $recipientAddresses): void
    {
        if ($existing === null) {
            return;
        }
        $own = $this->normalized($recipientAddresses);
        if ($own === []) {
            return;
        }
        foreach ($updated->select('VEVENT') as $event) {
            if (! $event instanceof Component) {
                continue;
            }
            $before = self::matching($existing, $event);
            if ($before === null || $this->ownPartstat($before, $own) !== 'ACCEPTED') {
                continue;
            }
            $event->remove('TRANSP');
            $kept = $before->select('TRANSP')[0] ?? null;
            if ($kept instanceof Property) {
                $event->add(clone $kept);
            }
        }
    }

    /**
     * @return list<string> normalized calendar-user addresses (no `mailto:`)
     */
    private function ownAddresses(string $username): array
    {
        return $this->normalized($this->addresses->addressesForUsername($username));
    }

    /**
     * @param  list<string>  $addresses
     * @return list<string>
     */
    private function normalized(array $addresses): array
    {
        $out = [];
        foreach ($addresses as $address) {
            $normalized = $this->addresses->calendarUserAddress($address);
            if ($normalized !== null) {
                $out[] = $normalized;
            }
        }

        return array_values(array_unique($out));
    }

    /**
     * @param  list<string>  $own
     */
    private function isNotInviteCopy(Component $event, array $own): bool
    {
        // True when the event has no ORGANIZER or the user organized it themselves.
        $organizer = $event->select('ORGANIZER')[0] ?? null;
        if (! $organizer instanceof Property) {
            return true;
        }

        return in_array($this->addresses->calendarUserAddress((string) $organizer->getValue()), $own, true);
    }

    /**
     * @param  list<string>  $own
     */
    private function ownPartstat(Component $event, array $own): ?string
    {
        foreach ($event->select('ATTENDEE') as $attendee) {
            if (! $attendee instanceof Property
                || ! in_array($this->addresses->calendarUserAddress((string) $attendee->getValue()), $own, true)) {
                continue;
            }
            $partstat = $attendee['PARTSTAT'] ?? null;

            return strtoupper(trim($partstat !== null ? (string) $partstat : 'NEEDS-ACTION'));
        }

        return null;
    }

    /**
     * The component of `$calendar` for the same occurrence as `$event`: same
     * RECURRENCE-ID, else the master (a new exception starts from the series).
     */
    private static function matching(VCalendar $calendar, Component $event): ?Component
    {
        $wanted = self::recurrenceKey($event);
        $master = null;
        foreach ($calendar->select('VEVENT') as $candidate) {
            if (! $candidate instanceof Component) {
                continue;
            }
            $key = self::recurrenceKey($candidate);
            if ($key === $wanted) {
                return $candidate;
            }
            if ($key === '') {
                $master = $candidate;
            }
        }

        return $master;
    }

    private static function recurrenceKey(Component $event): string
    {
        $recurrence = $event->select('RECURRENCE-ID')[0] ?? null;
        if (! $recurrence instanceof Property) {
            return '';
        }
        if ($recurrence instanceof Property\ICalendar\DateTime) {
            return (string) $recurrence->getDateTime()->getTimestamp();
        }

        return trim((string) $recurrence->getValue());
    }

    private static function read(string $ics): ?VCalendar
    {
        try {
            $parsed = Reader::read($ics);
        } catch (\Throwable) {
            return null;
        }

        return $parsed instanceof VCalendar ? $parsed : null;
    }
}
