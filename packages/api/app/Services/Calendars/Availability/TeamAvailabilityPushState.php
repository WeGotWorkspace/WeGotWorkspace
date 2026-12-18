<?php

declare(strict_types=1);

namespace App\Services\Calendars\Availability;

use App\Models\CalendarAvailabilityOwner;
use App\Models\CalendarAvailabilityPref;
use App\Models\CalendarInstance;
use App\Models\CalendarSubscription;
use App\Models\GroupMember;
use App\Models\Principal;
use App\Services\Admin\AdminConstants;
use App\Services\Calendars\CollectionKind;
use App\Services\Projects\ProjectRegistry;
use App\Services\Teams\TeamColleagues;
use Sabre\DAV\Sharing\Plugin as SharingPlugin;

/**
 * Push state of the `TeamAvailability` type (#2520, docs/architecture/jmap-push.md): the
 * doorbell for "a colleague's availability may have changed". It says *that*; Calendar then
 * pulls `TeamMember/get` and `TeamMember/getAvailability` once.
 *
 * One opaque value per viewer, built from the people {@see AvailabilityAudience} lets the
 * viewer read (shared Team, switch on, account enabled), their listed settings, and the sync
 * tokens of the calendars that count towards their busy time ({@see CalendarCollectionAccess::availabilitySourceInstances()}
 * rules: own and Team event calendars, minus subscriptions, archived Projects and calendars the
 * person excluded). No raw token, calendar id or person leaves the server: the state is a
 * hash, or `0` when nobody is visible.
 *
 * A fixed number of reads whatever the number of colleagues (never one per person). Nothing is
 * cached across requests: the state stays precise (#2525 question 16). The write timing of a
 * visible colleague's calendars, including Teams the viewer is not in, is the accepted residual
 * signal (spec 2520, section 4).
 */
final class TeamAvailabilityPushState
{
    public function __construct(
        private readonly AvailabilityAudience $audience,
        private readonly TeamColleagues $colleagues,
        private readonly ProjectRegistry $projects,
    ) {}

    public function stateFor(string $viewer): string
    {
        $visible = $this->audience->visibleTo($viewer);
        if ($visible === []) {
            return '0';
        }

        $userUris = array_map(AvailabilitySettings::principalUri(...), $visible);
        $teamsOf = $this->teamUrisOf($userUris);
        $allTeamUris = array_values(array_unique(array_merge(...array_values($teamsOf ?: [[]]))));
        $owners = $this->ownerStamps($userUris);
        [$prefStamps, $excluded] = $this->prefs($userUris);
        $names = $this->displayNames($userUris);
        $calendars = $this->calendarsByPrincipal(array_merge($userUris, $allTeamUris));
        $subscribed = $this->subscribed(array_merge($userUris, $allTeamUris));
        $viewerTeams = array_map(
            static fn (string $slug): string => AdminConstants::GROUP_PREFIX.$slug,
            $this->colleagues->teamSlugsOf($viewer),
        );

        $lines = [];
        foreach ($visible as $username) {
            $uri = AvailabilitySettings::principalUri($username);
            $tokens = [];
            foreach (array_merge([$uri], $teamsOf[$uri] ?? []) as $ownerUri) {
                foreach ($calendars[$ownerUri] ?? [] as $calendar) {
                    $id = $calendar['calendarid'];
                    if (isset($subscribed[$ownerUri."\x1f".$calendar['uri']])
                        || isset($excluded[$uri."\x1f".$id])
                        || $this->projects->isArchived($id)) {
                        continue;
                    }
                    $tokens[$id] = $id.':'.$calendar['synctoken'];
                }
            }
            ksort($tokens);
            $shared = array_values(array_intersect($viewerTeams, $teamsOf[$uri] ?? []));
            sort($shared);
            $lines[] = implode("\x1f", [
                $username,
                $names[$uri] ?? '',
                $owners[$uri] ?? '',
                $prefStamps[$uri] ?? '',
                implode(',', $shared),
                implode(',', $tokens),
            ]);
        }
        sort($lines, SORT_STRING);

        return substr(hash('sha256', implode("\n", $lines)), 0, 16);
    }

    /**
     * Every Team (principal uri) each person is a member of, in one read.
     *
     * @param  list<string>  $userUris
     * @return array<string, list<string>>
     */
    private function teamUrisOf(array $userUris): array
    {
        $teams = [];
        $rows = GroupMember::query()
            ->join('principals as member', 'member.id', '=', 'groupmembers.member_id')
            ->join('principals as team', 'team.id', '=', 'groupmembers.principal_id')
            ->whereIn('member.uri', $userUris)
            ->where('team.uri', 'like', AdminConstants::GROUP_PREFIX.'%')
            ->get(['member.uri as member_uri', 'team.uri as team_uri']);
        foreach ($rows as $row) {
            $teams[(string) $row->getAttribute('member_uri')][] = (string) $row->getAttribute('team_uri');
        }
        foreach ($teams as $uri => $list) {
            sort($list);
            $teams[$uri] = $list;
        }

        return $teams;
    }

    /**
     * The switch stamp and the working-hours stamp (#2933) in one read. Everyone visible has an
     * owner row (their switch is on), so a left join from it finds every working-hours row.
     *
     * @param  list<string>  $userUris
     * @return array<string, string> principal uri => switch stamp, then working-hours stamp
     */
    private function ownerStamps(array $userUris): array
    {
        $stamps = [];
        $rows = CalendarAvailabilityOwner::query()
            ->leftJoin('calendar_working_hours as hours', 'hours.principal_uri', '=', 'calendar_availability_owners.principal_uri')
            ->whereIn('calendar_availability_owners.principal_uri', $userUris)
            ->get(['calendar_availability_owners.principal_uri', 'calendar_availability_owners.updated_at', 'hours.updated_at as hours_updated_at']);
        foreach ($rows as $row) {
            $stamps[(string) $row->getAttribute('principal_uri')] = $row->getRawOriginal('updated_at').'/'.$row->getRawOriginal('hours_updated_at');
        }

        return $stamps;
    }

    /**
     * @param  list<string>  $userUris
     * @return array{0: array<string, string>, 1: array<string, true>} the newest pref stamp per person, and the excluded `uri\x1fcalendarid` pairs
     */
    private function prefs(array $userUris): array
    {
        $stamps = [];
        $excluded = [];
        foreach (CalendarAvailabilityPref::query()->whereIn('principal_uri', $userUris)->get(['principal_uri', 'calendarid', 'include', 'updated_at']) as $row) {
            $uri = (string) $row->getAttribute('principal_uri');
            $stamp = (string) $row->getRawOriginal('updated_at');
            if (! isset($stamps[$uri]) || $stamp > $stamps[$uri]) {
                $stamps[$uri] = $stamp;
            }
            if (! (bool) $row->getAttribute('include')) {
                $excluded[$uri."\x1f".(int) $row->getAttribute('calendarid')] = true;
            }
        }

        return [$stamps, $excluded];
    }

    /**
     * @param  list<string>  $userUris
     * @return array<string, string> principal uri => display name
     */
    private function displayNames(array $userUris): array
    {
        $names = [];
        foreach (Principal::query()->whereIn('uri', $userUris)->get(['uri', 'displayname']) as $row) {
            $names[(string) $row->getAttribute('uri')] = trim((string) $row->getAttribute('displayname'));
        }

        return $names;
    }

    /**
     * The owned event calendars of every principal, one read.
     *
     * @param  list<string>  $principalUris
     * @return array<string, list<array{uri: string, calendarid: int, synctoken: int}>>
     */
    private function calendarsByPrincipal(array $principalUris): array
    {
        $byPrincipal = [];
        $rows = CalendarInstance::query()
            ->join('calendars', 'calendars.id', '=', 'calendarinstances.calendarid')
            ->whereIn('calendarinstances.principaluri', $principalUris)
            ->where('calendarinstances.access', SharingPlugin::ACCESS_SHAREDOWNER)
            ->whereExists(
                fn ($sub) => $sub->from('calendar_collection_meta')
                    ->whereColumn('calendar_collection_meta.calendarid', 'calendars.id')
                    ->where('calendar_collection_meta.kind', CollectionKind::EventCalendar->value)
            )
            ->get(['calendarinstances.principaluri as owner_uri', 'calendarinstances.uri as uri', 'calendarinstances.calendarid as calendarid', 'calendars.synctoken as synctoken']);
        foreach ($rows as $row) {
            $byPrincipal[(string) $row->getAttribute('owner_uri')][] = [
                'uri' => (string) $row->getAttribute('uri'),
                'calendarid' => (int) $row->getAttribute('calendarid'),
                'synctoken' => (int) $row->getAttribute('synctoken'),
            ];
        }

        return $byPrincipal;
    }

    /**
     * Calendar subscriptions keyed on the principal that owns the subscribed calendar.
     *
     * @param  list<string>  $principalUris
     * @return array<string, true> `owner uri\x1fcalendar uri`
     */
    private function subscribed(array $principalUris): array
    {
        $subscribed = [];
        foreach (CalendarSubscription::query()->whereIn('principal_uri', $principalUris)->get(['principal_uri', 'calendar_uri']) as $row) {
            $subscribed[(string) $row->getAttribute('principal_uri')."\x1f".(string) $row->getAttribute('calendar_uri')] = true;
        }

        return $subscribed;
    }
}
