<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods\Concerns;

use App\Services\Jmap\JmapMethodException;

/**
 * Shared /changes argument handling (RFC 8620 §5.2).
 */
trait ValidatesChangesArguments
{
    /**
     * @param  array<string, mixed>  $args
     */
    private function sinceState(array $args): string
    {
        $sinceState = $args['sinceState'] ?? null;
        if (! is_string($sinceState)) {
            throw new JmapMethodException('invalidArguments', 'sinceState is required.');
        }

        $maxChanges = $args['maxChanges'] ?? null;
        if ($maxChanges !== null && (! is_int($maxChanges) || $maxChanges < 1)) {
            // Most types answer with everything at once (hasMoreChanges is
            // false) and only validate it; FileNode/changes honours it.
            throw new JmapMethodException('invalidArguments', 'maxChanges must be null or a positive integer.');
        }

        return $sinceState;
    }
}
