<?php

declare(strict_types=1);

namespace App\Services\Teams;

use App\Services\Jmap\JmapRequestContext;

/**
 * The users `TeamCandidate/query` found in this request (#3227), per viewer and Team.
 * `TeamCandidate/get` reads only these: a candidate is a search result, not a stored object, so
 * the search budget ({@see TeamMemberDirectory::CANDIDATE_REQUESTS_PER_MINUTE}) still bounds how
 * many people a team admin can look up, exactly as one REST search did. Kept in the batch's
 * {@see JmapRequestContext}: a later request, or a call outside a batch, finds nothing.
 */
final class TeamCandidateResults
{
    public function __construct(private readonly JmapRequestContext $context) {}

    /**
     * @param  list<array{username: string, displayName: string, email: string, isMember: bool}>  $candidates
     */
    public function remember(string $viewer, string $groupSlug, array $candidates): void
    {
        $key = self::key($viewer, $groupSlug);
        $found = $this->found();
        $rows = $found[$key] ?? [];
        foreach ($candidates as $candidate) {
            $rows[$candidate['username']] = $candidate;
        }
        $found[$key] = $rows;
    }

    /**
     * @return array{username: string, displayName: string, email: string, isMember: bool}|null
     */
    public function find(string $viewer, string $groupSlug, string $username): ?array
    {
        return $this->found()[self::key($viewer, $groupSlug)][$username] ?? null;
    }

    /**
     * @return \ArrayObject<string, array<string, array{username: string, displayName: string, email: string, isMember: bool}>>
     */
    private function found(): \ArrayObject
    {
        return $this->context->remember('teamCandidates', static fn (): \ArrayObject => new \ArrayObject);
    }

    private static function key(string $viewer, string $groupSlug): string
    {
        return TeamMembershipReader::normalise($viewer)."\x1f".$groupSlug;
    }
}
