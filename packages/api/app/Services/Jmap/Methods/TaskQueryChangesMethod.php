<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;

/**
 * Task/queryChanges (#3170): cannotCalculateChanges, matching the
 * always-false canCalculateChanges of Task/query, as on CalendarEvent.
 */
final class TaskQueryChangesMethod implements JmapMethodInterface
{
    public static function name(): string
    {
        return 'Task/queryChanges';
    }

    public static function capability(): string
    {
        return JmapCapabilities::TASKS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        throw new JmapMethodException('cannotCalculateChanges', 'Task/queryChanges is not supported.');
    }
}
