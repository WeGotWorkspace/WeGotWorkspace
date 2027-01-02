<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Jmap\JmapMethodException;

/**
 * `Foo/queryChanges` of an admin type (#3230). The query answers `canCalculateChanges: false`
 * (RFC 8620 §5.6), so this is always cannotCalculateChanges: the client runs the query again.
 */
abstract class AdminDirectoryQueryChangesMethod extends AdminDirectoryMethod
{
    protected function handleAsAdmin(string $username, array $args): array
    {
        if (! is_string($args['sinceQueryState'] ?? null)) {
            throw new JmapMethodException('invalidArguments', 'sinceQueryState is required.');
        }

        throw new JmapMethodException('cannotCalculateChanges', 'Run the query again.');
    }
}
