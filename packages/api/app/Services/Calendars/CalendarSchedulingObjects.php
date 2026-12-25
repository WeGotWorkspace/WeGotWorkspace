<?php

declare(strict_types=1);

namespace App\Services\Calendars;

use App\Models\CalendarInstance;
use App\Models\CalendarObject;
use App\Services\Projects\ProjectCollaboratorGrants;
use Illuminate\Support\Collection;
use Sabre\DAV\Sharing\Plugin as SharingPlugin;
use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\Reader;

/**
 * Resolves scheduling objects by UID inside calendars a principal owns.
 *
 * A UID is not a secret and not unique across users: every invite, feed and
 * import carries it. Lookups that write back therefore check the ORGANIZER of
 * what they find and never search a read-only share. Attendee copies (iTIP
 * REQUEST/CANCEL delivery, inbox RSVP) only use owner instances; the
 * organizer's event (REPLY, guest RSVP links) falls back to calendars shared
 * to the organizer with write access, where an invite can be organized.
 */
final class CalendarSchedulingObjects
{
    public function __construct(
        private readonly CalendarRepository $calendars,
        private readonly CalendarSchedulingDeliveryPolicy $policy,
        private readonly ProjectCollaboratorGrants $collaborators,
        private readonly CalendarPrincipalAddresses $addresses,
    ) {}

    /**
     * Objects with $uid in calendars $principalUri owns, lowest id first.
     * This is the set Sabre's own local delivery consults.
     *
     * @return Collection<int, array{object: CalendarObject, instance: CalendarInstance}>
     */
    public function ownedByPrincipal(string $principalUri, string $uid): Collection
    {
        return $this->ownedByPrincipals([$principalUri], $uid);
    }

    /**
     * The user's own invite copy: personal calendars first, then calendars of
     * the user's groups. The copy must name someone else as ORGANIZER, and a
     * group calendar object that is the organizer's own event is skipped.
     *
     * @return array{object: CalendarObject, instance: CalendarInstance}|null
     */
    public function attendeeCopy(string $username, string $uid): ?array
    {
        if ($uid === '') {
            return null;
        }
        $principalUris = $this->calendars->accessiblePrincipalUris($username);
        $personal = array_shift($principalUris);
        $userPrincipal = 'principals/'.$username;

        foreach ($this->ownedByPrincipals([(string) $personal], $uid) as $candidate) {
            if ($this->isInviteCopyFor($candidate['object'], $userPrincipal)) {
                return $candidate;
            }
        }

        foreach ($this->ownedByPrincipals($principalUris, $uid) as $candidate) {
            if (! $this->isInviteCopyFor($candidate['object'], $userPrincipal)) {
                continue;
            }
            $organizer = $this->policy->organizerPrincipalUri($this->parse($candidate['object']));
            $organizerEvent = $organizer !== null
                ? $this->organizerEvent(substr($organizer, strlen('principals/')), $uid)
                : null;
            if ($organizerEvent !== null && $organizerEvent['object']->is($candidate['object'])) {
                continue;
            }

            return $candidate;
        }

        return null;
    }

    /**
     * The organizer's event: an object whose ORGANIZER is $username, in the
     * organizer's personal calendars first, then the organizer's group
     * calendars (invites may be organized from a group calendar), then
     * calendars shared to the organizer or their groups with write access
     * (an invite organized there), then the Project calendars a collaborator
     * grant opens (a collaborator has no Team). Read-only shares are never searched.
     *
     * @return array{object: CalendarObject, instance: CalendarInstance}|null
     */
    public function organizerEvent(string $username, string $uid): ?array
    {
        if ($uid === '' || $username === '' || str_contains($username, '/')) {
            return null;
        }
        $principalUris = $this->calendars->accessiblePrincipalUris($username);
        $personal = array_shift($principalUris);
        $userPrincipal = 'principals/'.$username;

        $allPrincipals = [(string) $personal, ...$principalUris];
        $tiers = [
            fn (): Collection => $this->ownedByPrincipals([(string) $personal], $uid),
            fn (): Collection => $this->ownedByPrincipals($principalUris, $uid),
            fn (): Collection => $this->objectsInInstances($allPrincipals, $uid, [SharingPlugin::ACCESS_READWRITE], false),
            // A collaborator has no Team principal: the Project calendars their grant opens.
            fn (): Collection => $this->ownedByPrincipals($this->collaborators->ownerPrincipalUrisOf($username), $uid)
                ->filter(fn (array $row): bool => $this->collaborators->opensCalendar($username, (int) $row['object']->calendarid))
                ->values(),
        ];
        foreach ($tiers as $tier) {
            foreach ($tier() as $candidate) {
                if ($this->policy->organizerPrincipalUri($this->parse($candidate['object'])) === $userPrincipal) {
                    return $candidate;
                }
            }
        }

        return null;
    }

    /**
     * {@see attendeeCopy} for many uids at once: a fixed number of queries
     * however many uids. A copy on a group calendar is checked against the
     * organizer's event one by one, which only happens for a copy moved there.
     *
     * @param  list<string>  $uids
     * @return array<string, array{object: CalendarObject, instance: CalendarInstance}>
     */
    public function attendeeCopies(string $username, array $uids): array
    {
        $uids = array_values(array_unique(array_filter($uids, static fn (string $uid): bool => $uid !== '')));
        if ($uids === [] || $username === '' || str_contains($username, '/')) {
            return [];
        }
        $principalUris = $this->calendars->accessiblePrincipalUris($username);
        $personal = (string) array_shift($principalUris);
        $userPrincipal = 'principals/'.$username;

        $instances = $this->ownedInstances([$personal, ...$principalUris]);
        $objects = $this->objectsOf($instances, $uids);
        $memo = [];
        $out = [];
        foreach ([[$personal], $principalUris] as $tier => $tierPrincipals) {
            foreach ($objects as $object) {
                $uid = (string) $object->uid;
                $instance = $instances->get((int) $object->calendarid);
                if (isset($out[$uid]) || ! $instance instanceof CalendarInstance
                    || ! in_array((string) $instance->principaluri, $tierPrincipals, true)) {
                    continue;
                }
                $calendar = $this->parse($object);
                $organizer = $this->organizerPrincipal($calendar, $memo);
                if ($calendar === null || $this->policy->organizers($calendar) === [] || $organizer === $userPrincipal) {
                    continue;
                }
                if ($tier === 1 && $organizer !== null) {
                    $organizerEvent = $this->organizerEvent(substr($organizer, strlen('principals/')), $uid);
                    if ($organizerEvent !== null && $organizerEvent['object']->is($object)) {
                        continue;
                    }
                }
                $out[$uid] = ['object' => $object, 'instance' => $instance];
            }
        }

        return $out;
    }

    /**
     * {@see organizerEvent} for many uids at once: the candidate calendars are
     * read once, their objects in one query, and each ORGANIZER address is
     * resolved once. The tiers and their order are the same.
     *
     * @param  list<string>  $uids
     * @return array<string, array{object: CalendarObject, instance: CalendarInstance}>
     */
    public function organizerEvents(string $username, array $uids): array
    {
        $uids = array_values(array_unique(array_filter($uids, static fn (string $uid): bool => $uid !== '')));
        if ($uids === [] || $username === '' || str_contains($username, '/')) {
            return [];
        }
        $principalUris = $this->calendars->accessiblePrincipalUris($username);
        $personal = (string) array_shift($principalUris);
        $all = [$personal, ...$principalUris];
        $projectOwners = $this->collaborators->ownerPrincipalUrisOf($username);
        $userPrincipal = 'principals/'.$username;

        $instances = CalendarInstance::query()
            ->whereIn('principaluri', array_values(array_unique([...$all, ...$projectOwners])))
            ->get();
        // Per calendar the lowest tier any of its instances falls in.
        $tiers = [];
        foreach ($instances as $instance) {
            $owned = $this->isOwned($instance);
            $principal = (string) $instance->principaluri;
            $tier = match (true) {
                $owned && $principal === $personal => 0,
                $owned && in_array($principal, $principalUris, true) => 1,
                (int) $instance->access === SharingPlugin::ACCESS_READWRITE && in_array($principal, $all, true) => 2,
                $owned && in_array($principal, $projectOwners, true)
                    && $this->collaborators->opensCalendar($username, (int) $instance->calendarid) => 3,
                default => null,
            };
            if ($tier !== null) {
                $calendarId = (int) $instance->calendarid;
                if (! isset($tiers[$calendarId]) || $tier < $tiers[$calendarId]['tier']) {
                    $tiers[$calendarId] = ['tier' => $tier, 'instance' => $instance];
                }
            }
        }
        if ($tiers === []) {
            return [];
        }
        $objects = CalendarObject::query()
            ->whereIn('uid', $uids)
            ->whereIn('calendarid', array_keys($tiers))
            ->orderBy('id')
            ->get();

        $memo = [];
        $best = [];
        foreach ($objects as $object) {
            $uid = (string) $object->uid;
            $placed = $tiers[(int) $object->calendarid];
            if (isset($best[$uid]) && $best[$uid]['tier'] <= $placed['tier']) {
                continue;
            }
            if ($this->organizerPrincipal($this->parse($object), $memo) !== $userPrincipal) {
                continue;
            }
            $best[$uid] = ['tier' => $placed['tier'], 'object' => $object, 'instance' => $placed['instance']];
        }

        return array_map(
            static fn (array $row): array => ['object' => $row['object'], 'instance' => $row['instance']],
            $best,
        );
    }

    public function parse(CalendarObject $object): ?VCalendar
    {
        $raw = is_string($object->calendardata) ? $object->calendardata : '';
        if ($raw === '') {
            return null;
        }
        try {
            $parsed = Reader::read($raw);
        } catch (\Throwable) {
            return null;
        }

        return $parsed instanceof VCalendar ? $parsed : null;
    }

    private function isOwned(CalendarInstance $instance): bool
    {
        return $instance->access === null || (int) $instance->access === SharingPlugin::ACCESS_SHAREDOWNER;
    }

    /**
     * The instances in $principalUris the principal owns, by calendar id.
     *
     * @param  list<string>  $principalUris
     * @return Collection<int, CalendarInstance>
     */
    private function ownedInstances(array $principalUris): Collection
    {
        return CalendarInstance::query()
            ->whereIn('principaluri', $principalUris)
            ->where(function ($query): void {
                $query->where('access', SharingPlugin::ACCESS_SHAREDOWNER)->orWhereNull('access');
            })
            ->get()
            ->keyBy(static fn (CalendarInstance $instance): int => (int) $instance->calendarid);
    }

    /**
     * @param  Collection<int, CalendarInstance>  $instances
     * @param  list<string>  $uids
     * @return Collection<int, CalendarObject>
     */
    private function objectsOf(Collection $instances, array $uids): Collection
    {
        if ($instances->isEmpty()) {
            return collect();
        }

        return CalendarObject::query()
            ->whereIn('uid', $uids)
            ->whereIn('calendarid', $instances->keys()->all())
            ->orderBy('id')
            ->get();
    }

    /**
     * {@see CalendarSchedulingDeliveryPolicy::organizerPrincipalUri}, with each
     * ORGANIZER address resolved once per $memo.
     *
     * @param  array<string, ?string>  $memo
     */
    private function organizerPrincipal(?VCalendar $calendar, array &$memo): ?string
    {
        if ($calendar === null) {
            return null;
        }
        $principalUri = null;
        foreach ($this->policy->organizers($calendar) as $organizer) {
            if (! array_key_exists($organizer, $memo)) {
                $principal = $this->addresses->principalForMailto($organizer);
                $memo[$organizer] = $principal === null ? null : (string) $principal->uri;
            }
            $resolved = $memo[$organizer];
            if ($resolved === null || ($principalUri !== null && $principalUri !== $resolved)) {
                return null;
            }
            $principalUri = $resolved;
        }

        return $principalUri;
    }

    private function isInviteCopyFor(CalendarObject $object, string $userPrincipal): bool
    {
        $calendar = $this->parse($object);

        return $calendar !== null
            && $this->policy->organizers($calendar) !== []
            && $this->policy->organizerPrincipalUri($calendar) !== $userPrincipal;
    }

    /**
     * @param  list<string>  $principalUris
     * @return Collection<int, array{object: CalendarObject, instance: CalendarInstance}>
     */
    private function ownedByPrincipals(array $principalUris, string $uid): Collection
    {
        return $this->objectsInInstances($principalUris, $uid, [SharingPlugin::ACCESS_SHAREDOWNER], true);
    }

    /**
     * @param  list<string>  $principalUris
     * @param  list<int>  $accessLevels
     * @return Collection<int, array{object: CalendarObject, instance: CalendarInstance}>
     */
    private function objectsInInstances(array $principalUris, string $uid, array $accessLevels, bool $includeNullAccess): Collection
    {
        if ($uid === '' || $principalUris === []) {
            return collect();
        }
        $instances = CalendarInstance::query()
            ->whereIn('principaluri', $principalUris)
            ->where(function ($query) use ($accessLevels, $includeNullAccess): void {
                $query->whereIn('access', $accessLevels);
                if ($includeNullAccess) {
                    $query->orWhereNull('access');
                }
            })
            ->get()
            ->keyBy(static fn (CalendarInstance $instance): int => (int) $instance->calendarid);
        if ($instances->isEmpty()) {
            return collect();
        }

        return CalendarObject::query()
            ->where('uid', $uid)
            ->whereIn('calendarid', $instances->keys()->all())
            ->orderBy('id')
            ->get()
            ->map(static fn (CalendarObject $object): array => [
                'object' => $object,
                'instance' => $instances->get((int) $object->calendarid),
            ])
            ->filter(static fn (array $row): bool => $row['instance'] instanceof CalendarInstance)
            ->values();
    }
}
