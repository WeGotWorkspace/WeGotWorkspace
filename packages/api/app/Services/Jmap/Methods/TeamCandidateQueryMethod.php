<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\HandlesQueryArguments;
use App\Services\Teams\TeamCandidateResults;
use App\Services\Teams\TeamMemberDirectory;

/**
 * TeamCandidate/query (#3227): users a team admin of the Team (or an organization admin) may
 * add, whose username, display name or email contains `filter.text`. Ids are usernames, ordered.
 * `filter.teamId` and `filter.text` (two characters or more) are required. A page holds at most
 * `maxCandidatesPerQuery` ids; `total` counts every match. A Team the caller may not manage
 * gives the same `invalidArguments` as an unknown Team. Each call spends one of the caller's
 * searches per minute (`serverUnavailable` with `retryAfter` when spent). Fetch the rows with
 * `TeamCandidate/get` in the same request, by result reference.
 */
final class TeamCandidateQueryMethod implements JmapMethodInterface
{
    use HandlesQueryArguments;

    public function __construct(
        private readonly TeamMemberDirectory $directory,
        private readonly TeamCandidateResults $results,
    ) {}

    public static function name(): string
    {
        return 'TeamCandidate/query';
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
        $filter = $this->queryFilter($args, ['teamId', 'text']);
        $this->rejectQuerySort($args);
        [$position, $limit] = $this->queryWindowArguments($args);
        $limit = min($limit ?? TeamMemberDirectory::CANDIDATE_LIMIT, TeamMemberDirectory::CANDIDATE_LIMIT);
        $teamId = $filter['teamId'] ?? null;
        $text = $filter['text'] ?? null;
        if (! is_string($teamId) || $teamId === '' || ! is_string($text)) {
            throw new JmapMethodException('invalidArguments', 'filter.teamId and filter.text are required strings.');
        }

        try {
            $matches = $this->directory->candidates($username, $teamId, $text);
        } catch (ApiHttpException $e) {
            throw match ($e->getStatusCode()) {
                429 => new JmapMethodException('serverUnavailable', 'Too many searches. Try again shortly.', [
                    'retryAfter' => (int) ($e->getHeaders()['Retry-After'] ?? 60),
                ]),
                404 => new JmapMethodException('invalidArguments', 'Team not found.'),
                default => new JmapMethodException('invalidArguments', $e->getMessage()),
            };
        }

        $page = array_slice($matches, $position, $limit);
        $this->results->remember($username, $teamId, $page);

        return $this->queryResponse($username, self::queryState($matches), array_column($matches, 'username'), $position, $limit);
    }

    /**
     * @param  list<array{username: string, isMember: bool}>  $matches
     */
    private static function queryState(array $matches): string
    {
        $basis = '';
        foreach ($matches as $match) {
            $basis .= $match['username'].($match['isMember'] ? '+' : '-')."\n";
        }

        return substr(hash('sha256', $basis), 0, 16);
    }
}
