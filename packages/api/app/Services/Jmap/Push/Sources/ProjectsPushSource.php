<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;
use App\Services\Projects\ProjectJmapState;

final class ProjectsPushSource extends AbstractPushSource
{
    public function __construct(private readonly ProjectJmapState $states) {}

    public function name(): string
    {
        return 'projects';
    }

    public function types(): array
    {
        return ['Project', 'ProjectCollaborator'];
    }

    public function capability(): string
    {
        return JmapCapabilities::PROJECTS;
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same($this->stateFor($context->username));
    }

    /**
     * The JMAP state of `Project` and `ProjectCollaborator` (#3226): the string `Project/get`,
     * `Project/changes` and `ProjectCollaborator/get` answer. Joining or leaving a Team changes it.
     */
    public function stateFor(string $username): string
    {
        return $this->states->stateFor($username);
    }

    public function stateSource(): string
    {
        return 'per object, the change marker of its Team on `project_markers` and the user\'s team-admin role there, over the Projects of the user\'s Teams, the Projects they collaborate on and the collaborators the user can see';
    }

    public function note(): string
    {
        return 'WGW types for Projects (#817) and their collaborators (#2841); the client calls `Project/changes` (#3226). Joining or leaving a Team changes it too.';
    }
}
