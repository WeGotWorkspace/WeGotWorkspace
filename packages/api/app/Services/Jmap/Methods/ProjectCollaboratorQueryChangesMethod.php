<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;

/**
 * ProjectCollaborator/queryChanges (#3226): cannotCalculateChanges, matching the
 * always-false canCalculateChanges of ProjectCollaborator/query, as on Task.
 */
final class ProjectCollaboratorQueryChangesMethod implements JmapMethodInterface
{
    public static function name(): string
    {
        return 'ProjectCollaborator/queryChanges';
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
        throw new JmapMethodException('cannotCalculateChanges', 'ProjectCollaborator/queryChanges is not supported.');
    }
}
