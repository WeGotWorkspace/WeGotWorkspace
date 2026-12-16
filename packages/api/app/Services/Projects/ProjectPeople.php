<?php

declare(strict_types=1);

namespace App\Services\Projects;

use App\Models\Principal;
use App\Models\User;
use App\Services\Teams\TeamColleagues;

/**
 * The people a picker inside a Project's items offers (Epic #2841 chunk C): the Project's Team
 * members and its collaborators, for a member and for a collaborator alike. `origin` lets the
 * client mark people from outside. A guest has no email on their principal, so `email` is null
 * for them and they cannot be an iTIP attendee.
 *
 * Readable by the Project's Team members and its collaborators; anyone else gets the same 404
 * as an unknown Project.
 */
final class ProjectPeople
{
    public function __construct(
        private readonly ProjectService $projects,
        private readonly TeamColleagues $colleagues,
    ) {}

    /** @return list<array{username: string, displayName: string, email: string|null, origin: string}> */
    public function list(string $viewer, string $projectId): array
    {
        $project = $this->projects->findReadable($viewer, $projectId);
        $usernames = $this->colleagues->projectAudience((string) $project->id)->usernames();
        if ($usernames === []) {
            return [];
        }
        $users = User::query()->whereIn('username', $usernames)->get(['username', 'origin', 'enabled'])
            ->keyBy(static fn (User $user): string => strtolower((string) $user->username));
        $principals = Principal::query()
            ->whereIn('uri', array_map(static fn (string $username): string => 'principals/'.$username, $usernames))
            ->get(['uri', 'email', 'displayname'])
            ->keyBy(static fn (Principal $principal): string => strtolower(substr((string) $principal->uri, strlen('principals/'))));

        $people = [];
        foreach ($usernames as $username) {
            $user = $users->get($username);
            $principal = $principals->get($username);
            if ($principal === null || ($user !== null && ! $user->enabled)) {
                continue;
            }
            $name = trim((string) ($principal->displayname ?? ''));
            $email = trim((string) ($principal->email ?? ''));
            $people[] = [
                'username' => $username,
                'displayName' => $name !== '' ? $name : $username,
                'email' => $email !== '' ? $email : null,
                'origin' => (string) ($user->origin ?? User::ORIGIN_LOCAL),
            ];
        }

        return $people;
    }
}
