<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;
use App\Services\Projects\ProjectCollaboratorGrants;
use App\Services\Projects\ProjectMarkers;
use App\Services\Teams\TeamColleagues;

final class ProjectsPushSource extends AbstractPushSource
{
    public function __construct(
        private readonly TeamColleagues $colleagues,
        private readonly ProjectMarkers $projectMarkers,
        private readonly ProjectCollaboratorGrants $collaborators,
    ) {}

    public function name(): string
    {
        return 'projects';
    }

    public function types(): array
    {
        return ['Project'];
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same($this->stateFor($context->username));
    }

    /**
     * The `Project` state (#817): a hash over the caller's Team slugs and each Team's Project
     * marker. Joining or leaving a Team changes the set, so it changes the state. Public so
     * `GET /projects` can name the state its list was read for.
     */
    public function stateFor(string $username): string
    {
        $slugs = $this->colleagues->teamSlugsOf($username);
        sort($slugs, SORT_STRING);
        $basis = '';
        foreach ($this->projectMarkers->markersFor($slugs) as $slug => $marker) {
            $basis .= strlen((string) $slug).':'.$slug.'='.$marker."\n";
        }
        // Projects the user collaborates on (#2841): the grant set, and the marker of each one's
        // Team, so a rename and an add or remove both move the state. Nothing for a user without a grant.
        $fingerprint = $this->collaborators->fingerprintOf($username);
        if ($fingerprint !== '') {
            $teams = array_values(array_unique(array_column($this->collaborators->grantsOf($username), 'groupSlug')));
            sort($teams, SORT_STRING);
            $basis .= "collaborator\n".$fingerprint."\n";
            foreach ($this->projectMarkers->markersFor($teams) as $slug => $marker) {
                $basis .= strlen((string) $slug).':'.$slug.'='.$marker."\n";
            }
        }

        return substr(hash('sha256', $basis), 0, 16);
    }

    public function stateSource(): string
    {
        return 'a change marker per Team on `project_markers`, over the user\'s Teams and the Teams of the Projects they collaborate on, plus the collaborator grant set';
    }

    public function note(): string
    {
        return 'WGW type for Projects (#817); the client refetches `GET /projects`. Joining or leaving a Team changes it too.';
    }
}
