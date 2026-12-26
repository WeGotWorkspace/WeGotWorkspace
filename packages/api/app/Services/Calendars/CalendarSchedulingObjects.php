<?php

declare(strict_types=1);

namespace App\Services\Calendars;

use App\Models\CalendarInstance;
use App\Models\CalendarObject;
use App\Models\GroupMember;
use App\Models\ProjectCollaborator;
use App\Services\Admin\AdminConstants;
use App\Services\Projects\ProjectCollaboratorGrants;
use App\Services\Projects\ProjectKind;
use App\Services\Teams\TeamMembershipReader;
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
     * however many uids. A copy on a group calendar is skipped when it is the
     * organizer's own event, which happens for a copy moved there, for the
     * organizer's event on a Team calendar the reader belongs to and for a
     * collaborator's event on a Project calendar. All of those are checked
     * together, whatever their organizers.
     *
     * @param  list<string>  $uids
     * @return array<string, array{object: CalendarObject, instance: CalendarInstance}>
     */
    public function attendeeCopies(string $username, array $uids): array
    {
        return $this->forNotifications($username, $uids, [])[0];
    }

    /**
     * {@see attendeeCopies} and {@see organizerEvents} for one reader together:
     * the ORGANIZER addresses of both sets are resolved in one go, so the two
     * cost no more lookups than one.
     *
     * @param  list<string>  $inviteUids
     * @param  list<string>  $rsvpUids
     * @return array{0: array<string, array{object: CalendarObject, instance: CalendarInstance}>, 1: array<string, array{object: CalendarObject, instance: CalendarInstance}>}
     */
    public function forNotifications(string $username, array $inviteUids, array $rsvpUids): array
    {
        $copies = $this->attendeeCandidates($username, $inviteUids);
        $organized = $this->organizerCandidates($username, $rsvpUids);
        $memo = [];
        $this->primeOrganizers([...($copies['parsed'] ?? []), ...($organized['parsed'] ?? [])], $memo);

        return [
            $copies === null ? [] : $this->pickAttendeeCopies($copies, $username, $memo),
            $organized === null ? [] : $this->pickOrganizerEvents($organized, $username, $memo),
        ];
    }

    /**
     * The objects {@see attendeeCopies} chooses from, parsed, or null when there is nothing to look up.
     *
     * @param  list<string>  $uids
     * @return array{personal: string, principalUris: list<string>, instances: Collection<int, CalendarInstance>, objects: Collection<int, CalendarObject>, parsed: array<int, ?VCalendar>}|null
     */
    private function attendeeCandidates(string $username, array $uids): ?array
    {
        $uids = array_values(array_unique(array_filter($uids, static fn (string $uid): bool => $uid !== '')));
        if ($uids === [] || $username === '' || str_contains($username, '/')) {
            return null;
        }
        $principalUris = $this->calendars->accessiblePrincipalUris($username);
        $personal = (string) array_shift($principalUris);
        $instances = $this->ownedInstances([$personal, ...$principalUris]);
        $objects = $this->objectsOf($instances, $uids);
        $parsed = [];
        foreach ($objects as $object) {
            $parsed[(int) $object->id] = $this->parse($object);
        }

        return ['personal' => $personal, 'principalUris' => $principalUris, 'instances' => $instances, 'objects' => $objects, 'parsed' => $parsed];
    }

    /**
     * @param  array{personal: string, principalUris: list<string>, instances: Collection<int, CalendarInstance>, objects: Collection<int, CalendarObject>, parsed: array<int, ?VCalendar>}  $candidates
     * @param  array<string, ?string>  $memo
     * @return array<string, array{object: CalendarObject, instance: CalendarInstance}>
     */
    private function pickAttendeeCopies(array $candidates, string $username, array &$memo): array
    {
        ['personal' => $personal, 'principalUris' => $principalUris, 'instances' => $instances, 'objects' => $objects, 'parsed' => $parsed] = $candidates;
        $userPrincipal = 'principals/'.$username;

        $out = [];
        $groupCandidates = [];
        foreach ([[$personal], $principalUris] as $tier => $tierPrincipals) {
            foreach ($objects as $object) {
                $uid = (string) $object->uid;
                $instance = $instances->get((int) $object->calendarid);
                if (isset($out[$uid]) || ! $instance instanceof CalendarInstance
                    || ! in_array((string) $instance->principaluri, $tierPrincipals, true)) {
                    continue;
                }
                $calendar = $parsed[(int) $object->id];
                $organizer = $this->organizerPrincipal($calendar, $memo);
                if ($calendar === null || $this->policy->organizers($calendar) === [] || $organizer === $userPrincipal) {
                    continue;
                }
                if ($tier === 0) {
                    $out[$uid] = ['object' => $object, 'instance' => $instance];
                } elseif ($organizer !== null) {
                    $groupCandidates[(int) $object->id] = ['object' => $object, 'organizer' => substr($organizer, strlen('principals/'))];
                }
            }
        }
        $organizersOwn = $this->organizerEventIds($groupCandidates, $memo);
        foreach ($objects as $object) {
            $uid = (string) $object->uid;
            $instance = $instances->get((int) $object->calendarid);
            if (isset($out[$uid]) || ! $instance instanceof CalendarInstance
                || ! in_array((string) $instance->principaluri, $principalUris, true)) {
                continue;
            }
            $calendar = $parsed[(int) $object->id];
            if ($calendar === null || $this->policy->organizers($calendar) === []
                || $this->organizerPrincipal($calendar, $memo) === $userPrincipal
                || isset($organizersOwn[(int) $object->id])) {
                continue;
            }
            $out[$uid] = ['object' => $object, 'instance' => $instance];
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
        return $this->forNotifications($username, [], $uids)[1];
    }

    /**
     * The objects {@see organizerEvents} chooses from, parsed and placed in their
     * tiers, or null when there is nothing to look up.
     *
     * @param  list<string>  $uids
     * @return array{tiers: array<int, array{tier: int, instance: CalendarInstance}>, objects: Collection<int, CalendarObject>, parsed: array<int, ?VCalendar>}|null
     */
    private function organizerCandidates(string $username, array $uids): ?array
    {
        $uids = array_values(array_unique(array_filter($uids, static fn (string $uid): bool => $uid !== '')));
        if ($uids === [] || $username === '' || str_contains($username, '/')) {
            return null;
        }
        $principalUris = $this->calendars->accessiblePrincipalUris($username);
        $personal = (string) array_shift($principalUris);
        $all = [$personal, ...$principalUris];
        $projectOwners = $this->collaborators->ownerPrincipalUrisOf($username);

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
            return null;
        }
        $objects = CalendarObject::query()
            ->whereIn('uid', $uids)
            ->whereIn('calendarid', array_keys($tiers))
            ->orderBy('id')
            ->get();
        $parsed = [];
        foreach ($objects as $object) {
            $parsed[(int) $object->id] = $this->parse($object);
        }

        return ['tiers' => $tiers, 'objects' => $objects, 'parsed' => $parsed];
    }

    /**
     * @param  array{tiers: array<int, array{tier: int, instance: CalendarInstance}>, objects: Collection<int, CalendarObject>, parsed: array<int, ?VCalendar>}  $candidates
     * @param  array<string, ?string>  $memo
     * @return array<string, array{object: CalendarObject, instance: CalendarInstance}>
     */
    private function pickOrganizerEvents(array $candidates, string $username, array &$memo): array
    {
        ['tiers' => $tiers, 'objects' => $objects, 'parsed' => $parsed] = $candidates;
        $userPrincipal = 'principals/'.$username;
        $best = [];
        foreach ($objects as $object) {
            $uid = (string) $object->uid;
            $placed = $tiers[(int) $object->calendarid];
            if (isset($best[$uid]) && $best[$uid]['tier'] <= $placed['tier']) {
                continue;
            }
            if ($this->organizerPrincipal($parsed[(int) $object->id], $memo) !== $userPrincipal) {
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
        // The raw column: the model's docblock types access as int, but a row may hold NULL.
        $access = $instance->getRawOriginal('access');

        return $access === null || (int) $access === SharingPlugin::ACCESS_SHAREDOWNER;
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
     * Resolves every ORGANIZER address of $calendars into $memo with a fixed
     * number of queries, so {@see organizerPrincipal} never queries per row.
     *
     * @param  iterable<?VCalendar>  $calendars
     * @param  array<string, ?string>  $memo
     */
    private function primeOrganizers(iterable $calendars, array &$memo): void
    {
        $missing = [];
        foreach ($calendars as $calendar) {
            if ($calendar === null) {
                continue;
            }
            foreach ($this->policy->organizers($calendar) as $organizer) {
                if (! array_key_exists($organizer, $memo)) {
                    $missing[$organizer] = $organizer;
                }
            }
        }
        if ($missing !== []) {
            $memo = [...$memo, ...$this->addresses->principalUrisForMailtos(array_values($missing))];
        }
    }

    /**
     * {@see CalendarSchedulingDeliveryPolicy::organizerPrincipalUri}, reading the
     * ORGANIZER addresses {@see primeOrganizers} resolved into $memo.
     *
     * @param  array<string, ?string>  $memo
     */
    private function organizerPrincipal(?VCalendar $calendar, array &$memo): ?string
    {
        if ($calendar === null) {
            return null;
        }
        $this->primeOrganizers([$calendar], $memo);
        $principalUri = null;
        foreach ($this->policy->organizers($calendar) as $organizer) {
            $resolved = $memo[$organizer] ?? null;
            if ($resolved === null || ($principalUri !== null && $principalUri !== $resolved)) {
                return null;
            }
            $principalUri = $resolved;
        }

        return $principalUri;
    }

    /**
     * Which of the candidates {@see organizerEvent} would return for the
     * candidate's own organizer and uid, with a fixed number of queries
     * however many organizers there are. The tiers are the same, each organizer
     * against their own calendars. The Project tier is only looked at for a
     * candidate no earlier tier placed, in one query.
     *
     * @param  array<int, array{object: CalendarObject, organizer: string}>  $candidates  by object id
     * @param  array<string, ?string>  $memo
     * @return array<int, true> object ids
     */
    private function organizerEventIds(array $candidates, array &$memo): array
    {
        if ($candidates === []) {
            return [];
        }
        $wanted = [];
        foreach ($candidates as $candidate) {
            $organizer = TeamMembershipReader::normalise($candidate['organizer']);
            if ($organizer === '' || str_contains($organizer, '/')) {
                continue;
            }
            $wanted[$organizer][(string) $candidate['object']->uid] = true;
        }
        if ($wanted === []) {
            return [];
        }

        $personal = [];
        $groups = [];
        foreach (array_keys($wanted) as $organizer) {
            $personal[$organizer] = 'principals/'.$organizer;
            $groups[$organizer] = [];
        }
        $memberships = GroupMember::query()
            ->join('principals as g', 'g.id', '=', 'groupmembers.principal_id')
            ->join('principals as m', 'm.id', '=', 'groupmembers.member_id')
            ->whereIn('m.uri', array_values($personal))
            ->where('g.uri', 'like', AdminConstants::GROUP_PREFIX.'%')
            ->orderBy('g.uri')
            ->get(['g.uri as team_uri', 'm.uri as member_uri']);
        foreach ($memberships as $row) {
            $organizer = TeamMembershipReader::normalise(substr((string) $row->getAttribute('member_uri'), strlen('principals/')));
            if (isset($groups[$organizer])) {
                $groups[$organizer][(string) $row->getAttribute('team_uri')] = true;
            }
        }

        $principals = array_values($personal);
        foreach ($groups as $uris) {
            array_push($principals, ...array_keys($uris));
        }
        $instances = CalendarInstance::query()
            ->whereIn('principaluri', array_values(array_unique($principals)))
            ->get();
        $tiers = [];
        foreach ($wanted as $organizer => $_) {
            foreach ($instances as $instance) {
                $principal = (string) $instance->principaluri;
                $owned = $this->isOwned($instance);
                $tier = match (true) {
                    $owned && $principal === $personal[$organizer] => 0,
                    $owned && isset($groups[$organizer][$principal]) => 1,
                    (int) $instance->access === SharingPlugin::ACCESS_READWRITE
                        && ($principal === $personal[$organizer] || isset($groups[$organizer][$principal])) => 2,
                    default => null,
                };
                $calendarId = (int) $instance->calendarid;
                if ($tier !== null && (! isset($tiers[$organizer][$calendarId]) || $tier < $tiers[$organizer][$calendarId])) {
                    $tiers[$organizer][$calendarId] = $tier;
                }
            }
        }
        $calendarIds = [];
        foreach ($tiers as $byCalendar) {
            array_push($calendarIds, ...array_keys($byCalendar));
        }
        $objects = $calendarIds === [] ? collect() : CalendarObject::query()
            ->whereIn('uid', array_values(array_unique(array_map(static fn (array $c): string => (string) $c['object']->uid, $candidates))))
            ->whereIn('calendarid', array_values(array_unique($calendarIds)))
            ->orderBy('id')
            ->get();
        $parsed = [];
        foreach ($objects as $object) {
            $parsed[(int) $object->id] = $this->parse($object);
        }
        $this->primeOrganizers($parsed, $memo);
        $best = [];
        foreach ($objects as $object) {
            $uid = (string) $object->uid;
            foreach ($tiers as $organizer => $byCalendar) {
                $tier = $byCalendar[(int) $object->calendarid] ?? null;
                if ($tier === null || ! isset($wanted[$organizer][$uid])
                    || (isset($best[$organizer][$uid]) && $best[$organizer][$uid]['tier'] <= $tier)
                    || $this->organizerPrincipal($parsed[(int) $object->id], $memo) !== $personal[$organizer]) {
                    continue;
                }
                $best[$organizer][$uid] = ['tier' => $tier, 'id' => (int) $object->id];
            }
        }

        $found = [];
        // A collaborator has no Team: the one tier that can still match is their Project grant.
        $projectCandidates = [];
        foreach ($candidates as $id => $candidate) {
            $organizer = TeamMembershipReader::normalise($candidate['organizer']);
            $uid = (string) $candidate['object']->uid;
            if (isset($best[$organizer][$uid])) {
                if ($best[$organizer][$uid]['id'] === $id) {
                    $found[$id] = true;
                }
            } elseif ($organizer !== '' && ! str_contains($organizer, '/')) {
                $projectCandidates[$id] = [$organizer, (string) (int) $candidate['object']->calendarid];
            }
        }
        if ($projectCandidates !== []) {
            $own = [];
            $pairs = ProjectCollaborator::query()
                ->join('projects', 'projects.id', '=', 'project_collaborators.project_id')
                ->join('project_resources', 'project_resources.project_id', '=', 'projects.id')
                ->whereNull('projects.archived_at')
                ->whereIn('project_collaborators.username', array_values(array_unique(array_column($projectCandidates, 0))))
                ->whereIn('project_resources.locator', array_values(array_unique(array_column($projectCandidates, 1))))
                ->whereIn('project_resources.kind', array_map(static fn (ProjectKind $kind): string => $kind->value, ProjectKind::collections()))
                ->get(['project_collaborators.username as username', 'project_resources.locator as locator']);
            foreach ($pairs as $pair) {
                $own[TeamMembershipReader::normalise((string) $pair->getAttribute('username')).'|'.(string) $pair->getAttribute('locator')] = true;
            }
            foreach ($projectCandidates as $id => [$organizer, $calendarId]) {
                if (isset($own[$organizer.'|'.$calendarId])) {
                    $found[$id] = true;
                }
            }
        }

        return $found;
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
