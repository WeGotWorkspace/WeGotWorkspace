<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;
use App\Services\Projects\ProjectMarkers;
use App\Services\Teams\TeamColleagues;

final class ProjectsPushSource extends AbstractPushSource
{
    public function __construct(
        private readonly TeamColleagues $colleagues,
        private readonly ProjectMarkers $projectMarkers,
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

        return substr(hash('sha256', $basis), 0, 16);
    }

    public function stateSource(): string
    {
        return 'a change marker per Team on `project_markers`, over the user\'s Teams';
    }

    public function note(): string
    {
        return 'WGW type for Projects (#817); the client refetches `GET /projects`. Joining or leaving a Team changes it too.';
    }
}
