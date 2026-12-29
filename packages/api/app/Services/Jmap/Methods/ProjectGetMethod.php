<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\AnswersGetFromList;
use App\Services\Projects\ProjectJmapState;
use App\Services\Projects\ProjectService;

/**
 * Project/get (urn:wgw:jmap:projects, #3226): the Projects of the caller's Teams, archived ones
 * included (`archived`), and the live Projects they collaborate on from outside (#2841), in the
 * shape `GET /projects` answered. A Project of another Team is `notFound`, like an unknown id.
 *
 * Default Projects are provisioned first, and the state is read before the list: a change in
 * between makes the next push differ from it, so the client reads again rather than trusting a
 * list older than its state.
 */
final class ProjectGetMethod implements JmapMethodInterface
{
    use AnswersGetFromList;

    public function __construct(
        private readonly ProjectService $projects,
        private readonly ProjectJmapState $states,
    ) {}

    public static function name(): string
    {
        return 'Project/get';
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
        $this->projects->ensureDefaultsFor($username);
        $state = $this->states->stateFor($username);
        $all = $this->projects->list($username, true);

        return $this->answerFromList($username, $all, $args, $state);
    }
}
