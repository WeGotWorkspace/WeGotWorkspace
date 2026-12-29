<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;

/**
 * Project/queryChanges (#3226): cannotCalculateChanges, matching the
 * always-false canCalculateChanges of Project/query, as on Task.
 */
final class ProjectQueryChangesMethod implements JmapMethodInterface
{
    public static function name(): string
    {
        return 'Project/queryChanges';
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
        throw new JmapMethodException('cannotCalculateChanges', 'Project/queryChanges is not supported.');
    }
}
