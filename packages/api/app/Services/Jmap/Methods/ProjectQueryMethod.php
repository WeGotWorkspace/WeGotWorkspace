<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\HandlesQueryArguments;
use App\Services\Projects\ProjectJmapState;
use App\Services\Projects\ProjectService;

/**
 * Project/query (#3226): the ids Project/get lists, in its fixed order (per Team, the default
 * Project first, then by name), with `position`/`limit` in and `total` out (#3134). Filters:
 * `archived` (boolean) and `teamSlug`. No sort; `canCalculateChanges` is false, so a client
 * queries again when the state moves.
 */
final class ProjectQueryMethod implements JmapMethodInterface
{
    use HandlesQueryArguments;

    public function __construct(
        private readonly ProjectService $projects,
        private readonly ProjectJmapState $states,
    ) {}

    public static function name(): string
    {
        return 'Project/query';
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
        $filter = $this->queryFilter($args, ['archived', 'teamSlug']);
        $this->rejectQuerySort($args);
        [$position, $limit] = $this->queryWindowArguments($args);
        $archived = $filter['archived'] ?? null;
        if ($archived !== null && ! is_bool($archived)) {
            throw new JmapMethodException('invalidArguments', 'filter.archived must be a boolean.');
        }
        $teamSlug = $filter['teamSlug'] ?? null;
        if ($teamSlug !== null && ! is_string($teamSlug)) {
            throw new JmapMethodException('invalidArguments', 'filter.teamSlug must be a string.');
        }

        $this->projects->ensureDefaultsFor($username);
        $state = $this->states->stateFor($username);
        $ids = [];
        foreach ($this->projects->list($username, $archived !== false) as $project) {
            if (($archived !== null && $project['archived'] !== $archived)
                || ($teamSlug !== null && $project['teamSlug'] !== $teamSlug)) {
                continue;
            }
            $ids[] = (string) $project['id'];
        }

        return $this->queryResponse($username, $state, $ids, $position, $limit);
    }
}
