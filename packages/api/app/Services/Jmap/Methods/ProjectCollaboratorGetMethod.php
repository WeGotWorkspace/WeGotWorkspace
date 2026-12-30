<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Guest\ExternalUserGate;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\AnswersGetFromList;
use App\Services\Projects\ProjectCollaborators;
use App\Services\Projects\ProjectJmapState;

/**
 * ProjectCollaborator/get (#3226): the people from outside who work on the Projects of the
 * caller's Teams (#2841), for any member of the Project's Team. `email` is the address a guest
 * was invited at, for a team admin only. A collaborator of another Team's Project is `notFound`;
 * an invited guest gets `forbidden`, as on the old route. The state is the `Project` state.
 */
final class ProjectCollaboratorGetMethod implements JmapMethodInterface
{
    use AnswersGetFromList;

    public function __construct(
        private readonly ProjectCollaborators $collaborators,
        private readonly ProjectJmapState $states,
        private readonly ExternalUserGate $external,
    ) {}

    public static function name(): string
    {
        return 'ProjectCollaborator/get';
    }

    public static function capability(): string
    {
        return JmapCapabilities::PROJECTS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        if ($this->external->isExternal($username)) {
            throw new JmapMethodException('forbidden', 'Invited guests cannot list Project collaborators.');
        }
        $state = $this->states->stateFor($username);
        $all = $this->collaborators->listAll($username);

        return $this->answerFromList($username, $all, $args, $state);
    }
}
