<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;

/**
 * FileVersion/queryChanges (#3225): always `cannotCalculateChanges`
 * (FileVersion/query says `canCalculateChanges: false`); the client runs
 * the page again.
 */
final class FileVersionQueryChangesMethod implements JmapMethodInterface
{
    public static function name(): string
    {
        return 'FileVersion/queryChanges';
    }

    public static function capability(): string
    {
        return JmapCapabilities::VERSIONS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        throw new JmapMethodException('cannotCalculateChanges', 'FileVersion/queryChanges is not supported; run FileVersion/query again.');
    }
}
