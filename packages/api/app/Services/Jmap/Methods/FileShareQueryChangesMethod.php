<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;

/**
 * FileShare/queryChanges (#3223): always `cannotCalculateChanges`, as FileShare/query says
 * with `canCalculateChanges: false`. A client queries again; FileShare/changes keeps the
 * objects themselves in step.
 */
final class FileShareQueryChangesMethod implements JmapMethodInterface
{
    public static function name(): string
    {
        return 'FileShare/queryChanges';
    }

    public static function capability(): string
    {
        return JmapCapabilities::FILESHARE;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        throw new JmapMethodException('cannotCalculateChanges', 'FileShare/query results are not tracked; query again.');
    }
}
