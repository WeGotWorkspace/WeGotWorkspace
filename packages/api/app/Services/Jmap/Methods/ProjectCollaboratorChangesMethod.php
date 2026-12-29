<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Guest\ExternalUserGate;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\ProjectStateChanges;
use App\Services\Jmap\Methods\Concerns\ValidatesChangesArguments;
use App\Services\Projects\ProjectJmapState;

/**
 * ProjectCollaborator/changes (#3226): the collaborator entries of two {@see ProjectJmapState}
 * maps. A guest accepting their invitation does not move the state; the next write on that Team does.
 */
final class ProjectCollaboratorChangesMethod implements JmapMethodInterface
{
    use ProjectStateChanges;
    use ValidatesChangesArguments;

    public function __construct(
        private readonly ProjectJmapState $states,
        private readonly ExternalUserGate $external,
    ) {}

    public static function name(): string
    {
        return 'ProjectCollaborator/changes';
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

        return $this->stateChanges($username, $this->sinceState($args), $this->states, true);
    }
}
