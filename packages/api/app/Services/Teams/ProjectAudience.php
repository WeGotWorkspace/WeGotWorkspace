<?php

declare(strict_types=1);

namespace App\Services\Teams;

/**
 * The people inside one Project (Epic #2841): the members of the Project's Team plus the
 * Project's collaborators from outside. Pickers inside the Project's items (assignees, mentions,
 * the channel roster, the Project people list) use it on both sides, so a member finds the
 * collaborators and a collaborator finds the Team's members and the other collaborators.
 *
 * It is never "everyone": a collection outside any Project, or in a Project without
 * collaborators, gets {@see none()} or just the Team, and Team-wide surfaces (member list, DM
 * rail, availability, the Team presence room) never read it.
 */
final class ProjectAudience
{
    /** @var array<string, true> */
    private readonly array $memberIndex;

    /** @var array<string, true> */
    private readonly array $collaboratorIndex;

    /**
     * @param  list<string>  $members  normalised usernames of the Team's members
     * @param  list<string>  $collaborators  normalised usernames of the Project's collaborators
     */
    private function __construct(
        public readonly ?string $projectId,
        private readonly array $members,
        private readonly array $collaborators,
    ) {
        $this->memberIndex = array_fill_keys($members, true);
        $this->collaboratorIndex = array_fill_keys($collaborators, true);
    }

    /** Not a Project collection, or a Project without collaborators: nobody is added. */
    public static function none(): self
    {
        return new self(null, [], []);
    }

    /**
     * @param  list<string>  $members
     * @param  list<string>  $collaborators
     */
    public static function of(string $projectId, array $members, array $collaborators): self
    {
        $normalise = static fn (array $usernames): array => array_values(array_unique(array_map(TeamMembershipReader::normalise(...), $usernames)));

        return new self($projectId, $normalise($members), $normalise($collaborators));
    }

    public function hasCollaborators(): bool
    {
        return $this->collaborators !== [];
    }

    public function contains(string $username): bool
    {
        $username = TeamMembershipReader::normalise($username);

        return isset($this->memberIndex[$username]) || isset($this->collaboratorIndex[$username]);
    }

    public function isCollaborator(string $username): bool
    {
        return isset($this->collaboratorIndex[TeamMembershipReader::normalise($username)]);
    }

    /** @return list<string> */
    public function collaborators(): array
    {
        return $this->collaborators;
    }

    /**
     * Members and collaborators, sorted.
     *
     * @return list<string>
     */
    public function usernames(): array
    {
        $all = array_values(array_unique([...$this->members, ...$this->collaborators]));
        sort($all);

        return $all;
    }
}
