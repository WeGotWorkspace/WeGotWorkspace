<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Services\Guest\ExternalUserGate;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\HandlesQueryArguments;
use App\Services\Projects\ProjectCollaborators;
use App\Services\Projects\ProjectJmapState;

/**
 * ProjectCollaborator/query (#3226): the collaborators of one Project (`filter.projectId`,
 * required), in the order they were added, with `position`/`limit` and `total` (#3134). A Project
 * the caller cannot see answers no ids, like an unknown one.
 */
final class ProjectCollaboratorQueryMethod implements JmapMethodInterface
{
    use HandlesQueryArguments;

    public function __construct(
        private readonly ProjectCollaborators $collaborators,
        private readonly ProjectJmapState $states,
        private readonly ExternalUserGate $external,
    ) {}

    public static function name(): string
    {
        return 'ProjectCollaborator/query';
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
        $filter = $this->queryFilter($args, ['projectId']);
        $this->rejectQuerySort($args);
        [$position, $limit] = $this->queryWindowArguments($args);
        $projectId = $filter['projectId'] ?? null;
        if (! is_string($projectId) || $projectId === '') {
            throw new JmapMethodException('invalidArguments', 'filter.projectId is required.');
        }

        $state = $this->states->stateFor($username);
        try {
            $ids = array_map(static fn (array $row): string => (string) $row['id'], $this->collaborators->list($username, $projectId));
        } catch (ApiHttpException $e) {
            if ($e->errorCode() !== 'not_found') {
                throw $e;
            }
            $ids = [];
        }

        return $this->queryResponse($username, $state, $ids, $position, $limit);
    }
}
