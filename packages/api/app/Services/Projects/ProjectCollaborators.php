<?php

declare(strict_types=1);

namespace App\Services\Projects;

use App\Events\ProjectCollaboratorRemoved;
use App\Exceptions\ApiHttpException;
use App\Models\GuestIdentity;
use App\Models\Principal;
use App\Models\Project;
use App\Models\ProjectCollaborator;
use App\Models\User;
use App\Services\Guest\GuestIdentities;
use App\Services\Identity\EmailAddress;
use App\Services\Teams\TeamColleagues;
use App\Services\Teams\TeamRoles;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\RateLimiter;

/**
 * Project collaborators from outside the organization (Epic #2841): the only reader and writer
 * of `project_collaborators`.
 *
 * Only external people are added: an invited guest (`origin = guest`, #2840) or a federated user
 * (`origin = federated`, #2569). A local user, by username or by an email a local account uses,
 * is refused: they belong in the Team. That reveals no more than a team admin already sees when
 * adding Team members.
 *
 * | Operation      | Who                                        | Outside the Team |
 * |----------------|--------------------------------------------|------------------|
 * | list           | any member of the Project's Team           | 404              |
 * | add, remove    | a team admin of the Project's Team         | 404              |
 *
 * The grant is an access level on the Project's resources, computed on read (chunk B). Nothing
 * here writes `calendarinstances`, `groupmembers` or a DAV ACL.
 */
final class ProjectCollaborators
{
    /** Invitation mails one team admin may cause per hour: adding by email mails a stranger. */
    public const INVITE_MAILS_PER_HOUR = 30;

    public function __construct(
        private readonly ProjectService $projects,
        private readonly TeamRoles $roles,
        private readonly TeamColleagues $colleagues,
        private readonly GuestIdentities $guests,
        private readonly ProjectMarkers $markers,
        private readonly ProjectCollaboratorInviteMail $inviteMail,
        private readonly ProjectCollaboratorGrants $grants,
    ) {}

    /** @return list<array<string, mixed>> */
    public function list(string $viewer, string $projectId): array
    {
        $project = $this->projects->findVisible($viewer, $projectId);
        $rows = ProjectCollaborator::query()->where('project_id', $project->id)->orderBy('added_at')->orderBy('id')->get();
        // The address a guest was invited at is for the team admins who manage the list.
        $withEmail = $this->roles->mayManageProjects($viewer, (string) $project->group_slug);

        return $this->present(array_values($rows->all()), $withEmail);
    }

    /**
     * Every collaborator of every Project of the viewer's Teams (`ProjectCollaborator/get`, #3226):
     * the same rows {@see list()} gives per Project, the address only where the viewer is a team admin.
     *
     * @return list<array<string, mixed>>
     */
    public function listAll(string $viewer): array
    {
        $teamSlugs = $this->colleagues->teamSlugsOf($viewer);
        if ($teamSlugs === []) {
            return [];
        }
        $rows = ProjectCollaborator::query()
            ->join('projects', 'projects.id', '=', 'project_collaborators.project_id')
            ->whereIn('projects.group_slug', $teamSlugs)
            ->orderBy('project_collaborators.project_id')
            ->orderBy('project_collaborators.added_at')
            ->orderBy('project_collaborators.id')
            ->get(['project_collaborators.*', 'projects.group_slug']);
        $admin = array_flip($this->roles->teamAdminSlugsOf($viewer));
        $out = [];
        foreach ($rows->groupBy(static fn (ProjectCollaborator $row): string => (string) $row->getAttribute('group_slug')) as $slug => $group) {
            array_push($out, ...$this->present(array_values($group->all()), isset($admin[(string) $slug])));
        }

        return $out;
    }

    /** Removes the collaborator with this `ProjectCollaborator` id (`c{row id}`), with {@see remove()}'s checks. */
    public function removeById(string $viewer, string $id): void
    {
        $row = preg_match('/^'.ProjectJmapState::COLLABORATOR_PREFIX.'([0-9]{1,18})$/', $id, $match) === 1
            ? ProjectCollaborator::query()->find((int) $match[1])
            : null;
        if ($row === null) {
            throw new ApiHttpException(404, 'Collaborator not found.', 'not_found');
        }
        $this->remove($viewer, (string) $row->project_id, (string) $row->username);
    }

    /**
     * Add by `email` (finds or creates the guest and mails a sign-in link) or by `username` (an
     * existing guest or federated user).
     *
     * @param  array<string, mixed>  $payload
     * @return array{collaborator: array<string, mixed>, invitationMailed: bool}
     */
    public function add(string $viewer, string $projectId, array $payload): array
    {
        $project = $this->manageable($viewer, $projectId);
        // Before a guest is created: an archived Project takes nobody.
        $this->assertNotArchived($project);
        if ($project->default_for_group !== null) {
            // The default Project bundles the Team's own calendar, task list, notebook and whole Drive.
            throw new ApiHttpException(409, 'The default Project is the whole Team. Make a Project for the work you share.', 'default_project');
        }
        $email = $payload['email'] ?? null;
        $username = $payload['username'] ?? null;
        if (($email === null) === ($username === null)) {
            throw new ApiHttpException(400, 'Send either email or username.', 'invalidProperties', ['email', 'username']);
        }

        $mailTo = null;
        if ($email !== null) {
            $normalized = is_string($email) ? EmailAddress::normalize($email) : null;
            if ($normalized === null || filter_var($normalized, FILTER_VALIDATE_EMAIL) === false) {
                throw new ApiHttpException(400, 'Enter a valid email address.', 'invalidProperties', ['email']);
            }
            $this->refuseLocalEmail($normalized);
            $mayMail = $this->inviteMail->canSend();
            if ($mayMail) {
                $this->throttleInviteMail($viewer);
            }
            $displayName = is_string($payload['displayName'] ?? null) ? (string) $payload['displayName'] : '';
            $guest = $this->guests->findOrCreateForInvite($normalized, $displayName, $viewer);
            $target = $this->externalUser($guest->username);
            $mailTo = $mayMail ? $normalized : null;
        } else {
            $target = $this->externalUser(is_string($username) ? $username : '');
        }

        if ($this->colleagues->isOwnTeam($target->username, (string) $project->group_slug)) {
            throw new ApiHttpException(409, 'This person is already a member of the Team.', 'already_member');
        }

        $row = DB::connection('wgw')->transaction(function () use ($project, $target, $viewer): ProjectCollaborator {
            $locked = Project::query()->whereKey($project->id)->lockForUpdate()->first();
            if ($locked === null) {
                throw new ApiHttpException(404, 'Project not found.', 'not_found');
            }
            $this->assertNotArchived($locked);
            try {
                $row = ProjectCollaborator::query()->create([
                    'project_id' => $locked->id,
                    'username' => $target->username,
                    'added_by' => $viewer,
                    'added_at' => Carbon::now(),
                ]);
            } catch (UniqueConstraintViolationException) {
                throw new ApiHttpException(409, 'This person is already a collaborator of the Project.', 'already_collaborator');
            }
            $this->markers->bump((string) $locked->group_slug);

            return $row;
        });

        if ($mailTo !== null) {
            $inviter = (string) (Principal::forUsername($viewer)?->displayname ?: $viewer);
            $this->inviteMail->sendLater($mailTo, (string) $target->username, (string) $project->name, $inviter);
        }

        $this->grants->forget();

        return ['collaborator' => $this->present([$row])[0], 'invitationMailed' => $mailTo !== null];
    }

    public function remove(string $viewer, string $projectId, string $username): void
    {
        $project = $this->manageable($viewer, $projectId);
        $username = strtolower(trim($username));
        $deleted = DB::connection('wgw')->transaction(function () use ($project, $username): int {
            $deleted = ProjectCollaborator::query()->where('project_id', $project->id)->where('username', $username)->delete();
            if ($deleted > 0) {
                $this->markers->bump((string) $project->group_slug);
            }

            return $deleted;
        });
        if ($deleted === 0) {
            throw new ApiHttpException(404, 'Collaborator not found.', 'not_found');
        }
        $this->grants->forget();
        event(new ProjectCollaboratorRemoved((string) $project->id, (string) $project->group_slug, $username));
    }

    /**
     * Remove every collaborator of these Projects: archive, purge and Team delete. Runs inside the
     * caller's transaction; the events go out at once, and every live surface checks the grant
     * again at its next round, so an event sent before a rollback only drops a peer early.
     *
     * @param  list<string>  $projectIds
     */
    public function removeAllOf(array $projectIds): void
    {
        if ($projectIds === []) {
            return;
        }
        $rows = ProjectCollaborator::query()
            ->join('projects', 'projects.id', '=', 'project_collaborators.project_id')
            ->whereIn('project_collaborators.project_id', $projectIds)
            ->get(['project_collaborators.project_id', 'project_collaborators.username', 'projects.group_slug']);
        if ($rows->isEmpty()) {
            return;
        }
        ProjectCollaborator::query()->whereIn('project_id', $projectIds)->delete();
        $this->grants->forget();
        foreach ($rows as $row) {
            event(new ProjectCollaboratorRemoved((string) $row->project_id, (string) $row->getAttribute('group_slug'), (string) $row->username));
        }
    }

    /**
     * Removes every grant of one user, when their account is deleted: a later account with the
     * same username starts without them. Bumps each affected Team's marker and announces each row.
     */
    public function removeUser(string $username): void
    {
        $rows = ProjectCollaborator::query()
            ->join('projects', 'projects.id', '=', 'project_collaborators.project_id')
            ->where('project_collaborators.username', $username)
            ->get(['project_collaborators.project_id', 'projects.group_slug']);
        if ($rows->isEmpty()) {
            return;
        }
        ProjectCollaborator::query()->where('username', $username)->delete();
        foreach (array_unique($rows->map(static fn ($row): string => (string) $row->getAttribute('group_slug'))->all()) as $slug) {
            $this->markers->bump($slug);
        }
        foreach ($rows as $row) {
            event(new ProjectCollaboratorRemoved((string) $row->project_id, (string) $row->getAttribute('group_slug'), $username));
        }
    }

    private function manageable(string $viewer, string $projectId): Project
    {
        $project = $this->projects->findVisible($viewer, $projectId);
        if (! $this->roles->mayManageProjects($viewer, (string) $project->group_slug)) {
            throw new ApiHttpException(403, 'Only a team admin can change who works on a Project.', 'team_admin_only');
        }

        return $project;
    }

    private function assertNotArchived(Project $project): void
    {
        if ($project->archived_at !== null) {
            throw new ApiHttpException(409, 'An archived Project cannot be changed. Unarchive it first.', 'archived');
        }
    }

    /** A local account with this address belongs in the Team, not in a Project. */
    private function refuseLocalEmail(string $email): void
    {
        $uris = Principal::query()
            ->where('email', $email)
            ->where('uri', 'like', 'principals/%')
            ->where('uri', 'not like', 'principals/groups/%')
            ->pluck('uri')
            ->all();
        $usernames = array_map(static fn (mixed $uri): string => substr((string) $uri, strlen('principals/')), $uris);
        if ($usernames !== [] && User::query()->whereIn('username', $usernames)->where('origin', User::ORIGIN_LOCAL)->exists()) {
            throw $this->localUser();
        }
    }

    /** An enabled guest or federated user; a local user is refused, anyone else is not found. */
    private function externalUser(string $username): User
    {
        $user = User::query()->where('username', strtolower(trim($username)))->first();
        if ($user === null) {
            throw new ApiHttpException(404, 'No person from outside with that username.', 'not_found');
        }
        if ($user->hasLocalCredentials()) {
            throw $this->localUser();
        }
        if (! $user->isEnabled() || ($user->isGuest() && ! ($this->guests->findByUsername((string) $user->username)?->isActive() ?? false))) {
            throw new ApiHttpException(409, 'This person is blocked on this workspace.', 'blocked');
        }

        return $user;
    }

    private function localUser(): ApiHttpException
    {
        return new ApiHttpException(
            409,
            'This person has an account in this organization. Add them to the Team instead.',
            'local_user',
        );
    }

    private function throttleInviteMail(string $viewer): void
    {
        $key = 'project-collaborator-invite:'.hash('sha256', strtolower($viewer));
        if (RateLimiter::tooManyAttempts($key, self::INVITE_MAILS_PER_HOUR)) {
            throw new ApiHttpException(429, 'Too many invitations. Please try again later.', 'throttled');
        }
        RateLimiter::hit($key, 3600);
    }

    /**
     * `status`: a guest is `invited` until their first sign-in, then `accepted`. Someone from
     * another workspace signs in there, so they are `accepted` once added. `email` is the guest's
     * address, for a team admin only; null otherwise.
     *
     * @param  list<ProjectCollaborator>  $rows
     * @return list<array<string, mixed>>
     */
    private function present(array $rows, bool $withEmail = true): array
    {
        $usernames = array_map(static fn (ProjectCollaborator $row): string => (string) $row->username, $rows);
        $origins = User::query()->whereIn('username', $usernames)->pluck('origin', 'username')->all();
        $guests = GuestIdentity::query()->whereIn('username', $usernames)->get(['username', 'display_name', 'email_normalized', 'last_sign_in_at'])->keyBy('username');
        $guestNames = $guests->map(static fn (GuestIdentity $guest): string => (string) $guest->display_name)->all();
        $principalNames = Principal::query()
            ->whereIn('uri', array_map(static fn (string $u): string => 'principals/'.$u, $usernames))
            ->pluck('displayname', 'uri')
            ->all();

        return array_map(static function (ProjectCollaborator $row) use ($origins, $guests, $guestNames, $principalNames, $withEmail): array {
            $username = (string) $row->username;
            $name = $guestNames[$username] ?? $principalNames['principals/'.$username] ?? null;
            /** @var GuestIdentity|null $guest */
            $guest = $guests->get($username);

            return [
                'id' => ProjectJmapState::COLLABORATOR_PREFIX.$row->id,
                'projectId' => (string) $row->project_id,
                'username' => $username,
                'displayName' => is_string($name) && $name !== '' ? $name : $username,
                'origin' => (string) ($origins[$username] ?? User::ORIGIN_GUEST),
                'status' => $guest !== null && $guest->last_sign_in_at === null ? 'invited' : 'accepted',
                'email' => $withEmail && $guest !== null ? (string) $guest->email_normalized : null,
                'addedBy' => (string) $row->added_by,
                'addedAt' => $row->added_at?->toIso8601ZuluString(),
            ];
        }, $rows);
    }
}
