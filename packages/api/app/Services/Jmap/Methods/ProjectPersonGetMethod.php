<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\AnswersGetFromList;
use App\Services\Projects\ProjectPeople;

/**
 * ProjectPerson/get (#3226): who pickers inside one Project's items offer (#2841), the Team's
 * members and the Project's collaborators, for a member and a collaborator alike. The Project is
 * the required argument `projectId`; ids are usernames, like TeamMember/get. A Project the caller
 * cannot read answers an empty list, like an unknown one: every id is `notFound`. There is no
 * ProjectPerson/changes; clients compare `state`, a digest of the list.
 */
final class ProjectPersonGetMethod implements JmapMethodInterface
{
    use AnswersGetFromList;

    public function __construct(private readonly ProjectPeople $people) {}

    public static function name(): string
    {
        return 'ProjectPerson/get';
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
        $projectId = $args['projectId'] ?? null;
        if (! is_string($projectId) || $projectId === '') {
            throw new JmapMethodException('invalidArguments', 'projectId is required.');
        }
        try {
            $people = $this->people->list($username, $projectId);
        } catch (ApiHttpException $e) {
            if ($e->errorCode() !== 'not_found') {
                throw $e;
            }
            $people = [];
        }
        $all = array_map(static fn (array $person): array => ['id' => $person['username'], ...$person], $people);

        $state = substr(hash('sha256', (string) json_encode($all)), 0, 16);

        return $this->answerFromList($username, $all, $args, $state, ['projectId' => $projectId]);
    }
}
