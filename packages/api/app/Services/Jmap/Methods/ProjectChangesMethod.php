<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ProjectStateChanges;
use App\Services\Jmap\Methods\Concerns\ValidatesChangesArguments;
use App\Services\Projects\ProjectJmapState;
use App\Services\Projects\ProjectService;

/**
 * Project/changes (#3226): a diff of two {@see ProjectJmapState} maps. A Project whose Team had
 * any Project write since reads as `updated`. `hasMoreChanges` is false.
 */
final class ProjectChangesMethod implements JmapMethodInterface
{
    use ProjectStateChanges;
    use ValidatesChangesArguments;

    public function __construct(
        private readonly ProjectService $projects,
        private readonly ProjectJmapState $states,
    ) {}

    public static function name(): string
    {
        return 'Project/changes';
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

        return $this->stateChanges($username, $this->sinceState($args), $this->states, false);
    }
}
