<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Jmap\JmapMethodException;

/**
 * `Foo/queryChanges` of an admin type (Epic #3216). The query answers
 * `canCalculateChanges: false` (RFC 8620 §5.6), so this is always cannotCalculateChanges: the
 * lists are a page or two, and running the query again costs what a diff would.
 */
abstract class AdminQueryChangesMethod extends AdminMethod
{
    protected function answer(string $username, array $args): array
    {
        if (! is_string($args['sinceQueryState'] ?? null)) {
            throw new JmapMethodException('invalidArguments', 'sinceQueryState is required.');
        }

        throw new JmapMethodException('cannotCalculateChanges', 'Run the query again.');
    }
}
