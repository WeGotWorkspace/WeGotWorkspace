<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;

/**
 * TeamCandidate/queryChanges (#3227): a search is run again, never diffed. RFC 8620 §5.6 lets a
 * server always answer `cannotCalculateChanges`; `TeamCandidate/query` says
 * `canCalculateChanges: false`.
 */
final class TeamCandidateQueryChangesMethod implements JmapMethodInterface
{
    public static function name(): string
    {
        return 'TeamCandidate/queryChanges';
    }

    public static function capability(): string
    {
        return JmapCapabilities::TEAMS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        throw new JmapMethodException('cannotCalculateChanges', 'Run TeamCandidate/query again.');
    }
}
