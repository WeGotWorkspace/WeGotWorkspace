<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Services\Guest\ExternalUserGate;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ProjectSetItems;
use App\Services\Projects\ProjectCollaborators;
use App\Services\Projects\ProjectJmapState;

/**
 * ProjectCollaborator/set (#3226): a team admin of the Project's Team adds and removes people from
 * outside (#2841), with the checks and the invitation-mail rate limit of the old routes.
 *
 * - create `{projectId, email, displayName?}` finds or creates the guest and mails a sign-in link;
 *   `{projectId, username}` adds an existing guest or federated user. `created` carries the
 *   collaborator and `invitationMailed`.
 * - update is refused: a collaborator has nothing to change.
 * - destroy removes them; their access ends at once.
 */
final class ProjectCollaboratorSetMethod implements JmapMethodInterface
{
    use ProjectSetItems;

    private const CREATE_PROPERTIES = ['projectId', 'email', 'username', 'displayName'];

    public function __construct(
        private readonly ProjectCollaborators $collaborators,
        private readonly ProjectJmapState $states,
        private readonly ExternalUserGate $external,
    ) {}

    public static function name(): string
    {
        return 'ProjectCollaborator/set';
    }

    public static function capability(): string
    {
        return JmapCapabilities::PROJECTS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        [$oldState, $create, $update, $destroy] = $this->openSet($this->states, $username, $args);
        // A collaborator has nothing to change: every update is refused.
        $notUpdated = [];
        foreach (array_keys($update) as $id) {
            $notUpdated[(string) $id] = ['type' => 'forbidden', 'description' => 'A collaborator has nothing to change. Remove and add them again.'];
        }

        [$created, $notCreated] = $this->eachEntry($create, function (string $creationId, mixed $payload) use ($username): array {
            $this->external->assertNotExternal($username, 'Project collaborators');

            return $this->create($username, $payload);
        });
        [$destroyed, $notDestroyed] = $this->eachDestroy($destroy, function (string $id) use ($username): void {
            $this->external->assertNotExternal($username, 'Project collaborators');
            $this->collaborators->removeById($username, $id);
        });

        return $this->setResponse(
            $username,
            $oldState,
            $this->states->stateFor($username),
            ['created' => $created],
            $destroyed,
            ['notCreated' => $notCreated, 'notUpdated' => $notUpdated, 'notDestroyed' => $notDestroyed],
        );
    }

    /** @return array<string, mixed> the collaborator, with `invitationMailed` */
    private function create(string $username, mixed $payload): array
    {
        $payload = $this->object($payload, self::CREATE_PROPERTIES);
        $projectId = $payload['projectId'] ?? null;
        if (! is_string($projectId) || $projectId === '') {
            throw new ApiHttpException(400, 'projectId is required.', 'invalidProperties', ['projectId']);
        }
        unset($payload['projectId']);
        $added = $this->collaborators->add($username, $projectId, $payload);

        return [...$added['collaborator'], 'invitationMailed' => $added['invitationMailed']];
    }
}
