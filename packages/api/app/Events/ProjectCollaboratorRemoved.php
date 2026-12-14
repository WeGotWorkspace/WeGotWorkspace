<?php

declare(strict_types=1);

namespace App\Events;

/**
 * A collaborator lost their grant on a Project (Epic #2841): removed by a team admin, or the
 * Project was archived, purged or its Team deleted. Live surfaces that admit collaborators (the
 * Project room, the Project channel's calls, collab rooms of the Project's documents) listen and
 * drop the user's peers. Every one of them also checks the grant again at its next poll or send,
 * so a missed event delays the drop by one round and never keeps access.
 */
final readonly class ProjectCollaboratorRemoved
{
    public function __construct(
        public string $projectId,
        public string $groupSlug,
        public string $username,
    ) {}
}
