<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;
use App\Services\Teams\TeamCandidateResults;

/**
 * TeamCandidate/get (#3227): the rows of the users a `TeamCandidate/query` earlier in the same
 * request found for `teamId`: `username`, `displayName`, `email` and `isMember`. Anyone else is
 * `notFound`, so the search budget bounds every lookup ({@see TeamCandidateResults}).
 * `ids: null` is refused: name the ids, usually `#ids` from the query.
 */
final class TeamCandidateGetMethod implements JmapMethodInterface
{
    use HandlesGetArguments;

    public function __construct(private readonly TeamCandidateResults $results) {}

    public static function name(): string
    {
        return 'TeamCandidate/get';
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
        $teamId = $args['teamId'] ?? null;
        if (! is_string($teamId) || $teamId === '') {
            throw new JmapMethodException('invalidArguments', 'teamId is required.');
        }
        $ids = $this->requestedIds($args);
        if ($ids === null) {
            throw new JmapMethodException('invalidArguments', 'ids is required: the ids a TeamCandidate/query found.');
        }

        $projection = $this->getProjection($args);
        $list = [];
        $notFound = [];
        foreach ($ids as $id) {
            $row = $this->results->find($username, $teamId, $id);
            if ($row === null) {
                $notFound[] = $id;

                continue;
            }
            $list[] = $projection->apply(['id' => $row['username']] + $row);
        }

        return [
            'accountId' => $username,
            // Search results have no state of their own; this one never changes.
            'state' => '0',
            'list' => $list,
            'notFound' => $notFound,
        ];
    }
}
