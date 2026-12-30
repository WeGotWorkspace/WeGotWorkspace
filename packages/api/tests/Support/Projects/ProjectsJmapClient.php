<?php

declare(strict_types=1);

namespace Tests\Support\Projects;

use App\Services\Jmap\JmapCapabilities;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Response as HttpResponse;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Assert;
use Symfony\Component\HttpFoundation\Response;

/**
 * Projects calls for tests, made as real `POST /api/v1/jmap` requests (#3226) and answered in the
 * shape the removed REST routes had, so a test keeps its assertions: `assertCreated()`,
 * `assertNotFound()`, `assertJsonPath('code', 'archived')`, `json('resources.taskListId')`.
 *
 * Status of a refusal, from the SetError: `notFound` 404, `forbidden` 403 (409 when `wgw:reason`
 * names a state that refuses the write, as REST did), `invalidProperties` 400, `rateLimit` 429,
 * `serverFail` 500. The body is `{code, error}` with `code` the `wgw:reason`.
 *
 * The caller is whoever the test case acts as (`withBearer`, `asUser`): the account id comes from
 * the JMAP Session.
 */
final class ProjectsJmapClient
{
    private const USING = [JmapCapabilities::CORE, JmapCapabilities::PROJECTS];

    private const CONFLICTS = [
        'archived', 'default_project', 'not_archived', 'purge_in_progress',
        'already_member', 'already_collaborator', 'local_user', 'blocked',
    ];

    /**
     * @param  \Closure(string, array<string, mixed>|null): TestResponse<Response>  $send  GET (null body) or POST
     */
    public function __construct(private readonly \Closure $send) {}

    /** `GET /projects` (`archived`: `GET /projects?archived=1`): `{state, list}`. */
    public function list(bool $archived = false): TestResponse
    {
        return $this->request([
            ['Project/query', ['filter' => ['archived' => $archived]], 'q'],
            ['Project/get', ['#ids' => ['resultOf' => 'q', 'name' => 'Project/query', 'path' => '/ids']], 'g'],
        ], static fn (array $responses): array => ['state' => $responses[1]['state'], 'list' => $responses[1]['list']]);
    }

    /** `GET /projects/{id}`. */
    public function show(string $id): TestResponse
    {
        return $this->request([['Project/get', ['ids' => [$id]], 'g']], static function (array $responses): array|TestResponse {
            return $responses[0]['list'][0] ?? self::refusal(['type' => 'notFound', 'description' => 'Project not found.', 'wgw:reason' => 'not_found']);
        });
    }

    /** `POST /projects`. @param array<string, mixed> $payload */
    public function create(array $payload): TestResponse
    {
        return $this->set('Project/set', ['create' => ['p' => (object) $payload]], 'created', 'p', 201);
    }

    /** `PATCH /projects/{id}`. @param array<string, mixed> $patch */
    public function patch(string $id, array $patch): TestResponse
    {
        return $this->set('Project/set', ['update' => [$id => (object) $patch]], 'updated', $id);
    }

    /** `POST /projects/{id}/archive`. */
    public function archive(string $id): TestResponse
    {
        return $this->patch($id, ['archived' => true]);
    }

    /** `POST /projects/{id}/unarchive`. */
    public function unarchive(string $id): TestResponse
    {
        return $this->patch($id, ['archived' => false]);
    }

    /** `DELETE /projects/{id}`: purge. */
    public function purge(string $id): TestResponse
    {
        return $this->set('Project/set', ['destroy' => [$id]], 'destroyed', $id, 204);
    }

    /**
     * `GET /projects/{id}/collaborators`: `{list}`. A Project the caller cannot read is a 404, as
     * before (ProjectCollaborator/query answers it with no ids). A collaborator from outside, who
     * reads the Project, gets an empty list here where REST answered 404.
     */
    public function collaborators(string $projectId): TestResponse
    {
        return $this->request([
            ['Project/get', ['ids' => [$projectId], 'properties' => ['id', 'teamSlug']], 'p'],
            ['ProjectCollaborator/query', ['filter' => ['projectId' => $projectId]], 'q'],
            ['ProjectCollaborator/get', ['#ids' => ['resultOf' => 'q', 'name' => 'ProjectCollaborator/query', 'path' => '/ids']], 'g'],
        ], static function (array $responses): array|TestResponse {
            if (($responses[0]['list'] ?? []) === []) {
                return self::refusal(['type' => 'notFound', 'description' => 'Project not found.', 'wgw:reason' => 'not_found']);
            }

            return ['list' => $responses[2]['list']];
        });
    }

    /** `POST /projects/{id}/collaborators`: `{collaborator, invitationMailed}`. @param array<string, mixed> $payload */
    public function addCollaborator(string $projectId, array $payload): TestResponse
    {
        $response = $this->set('ProjectCollaborator/set', ['create' => ['c' => (object) ['projectId' => $projectId, ...$payload]]], 'created', 'c', 201);
        if ($response->status() !== 201) {
            return $response;
        }
        $created = (array) $response->json();
        $mailed = (bool) ($created['invitationMailed'] ?? false);
        unset($created['invitationMailed']);

        return self::answer(['collaborator' => $created, 'invitationMailed' => $mailed], 201);
    }

    /** `DELETE /projects/{id}/collaborators/{username}`. */
    public function removeCollaborator(string $projectId, string $username): TestResponse
    {
        $id = $this->collaboratorId($projectId, $username);
        if ($id instanceof TestResponse) {
            return $id;
        }
        if ($id === null) {
            return self::refusal(['type' => 'notFound', 'description' => 'Collaborator not found.', 'wgw:reason' => 'not_found']);
        }

        return $this->set('ProjectCollaborator/set', ['destroy' => [$id]], 'destroyed', $id, 204);
    }

    /** `GET /projects/{id}/people`: `{list}`; a Project the caller cannot read is a 404. */
    public function people(string $projectId): TestResponse
    {
        return $this->request([
            ['Project/get', ['ids' => [$projectId], 'properties' => ['id']], 'p'],
            ['ProjectPerson/get', ['projectId' => $projectId, 'ids' => null], 'g'],
        ], static function (array $responses): array|TestResponse {
            if (($responses[0]['list'] ?? []) === []) {
                return self::refusal(['type' => 'notFound', 'description' => 'Project not found.', 'wgw:reason' => 'not_found']);
            }

            return ['list' => array_map(static function (array $person): array {
                unset($person['id']);

                return $person;
            }, $responses[1]['list'])];
        });
    }

    /** The `Project` state, as Project/get answers it. */
    public function state(): string
    {
        return (string) $this->list()->assertOk()->json('state');
    }

    /** The JMAP response of raw method calls, for tests that check the protocol itself. @param list<array{0: string, 1: array<string, mixed>, 2: string}> $calls */
    public function raw(array $calls): TestResponse
    {
        return ($this->send)('/api/v1/jmap', ['using' => self::USING, 'methodCalls' => $this->withAccount($calls)]);
    }

    /** @return string|TestResponse<Response>|null the id, the refusal of the lookup, or null when not listed */
    private function collaboratorId(string $projectId, string $username): string|TestResponse|null
    {
        $raw = $this->raw([
            ['ProjectCollaborator/query', ['filter' => ['projectId' => $projectId]], 'q'],
            ['ProjectCollaborator/get', ['#ids' => ['resultOf' => 'q', 'name' => 'ProjectCollaborator/query', 'path' => '/ids'], 'properties' => ['id', 'username']], 'g'],
        ]);
        foreach ((array) $raw->json('methodResponses') as [$name, $answer]) {
            if ($name === 'error') {
                return self::refusal($answer);
            }
        }
        $args = $raw->json('methodResponses.1.1');
        foreach ($args['list'] as $row) {
            if (strtolower((string) $row['username']) === strtolower(trim($username))) {
                return (string) $row['id'];
            }
        }

        return null;
    }

    /** @param array<string, mixed> $args */
    private function set(string $method, array $args, string $bucket, string $key, int $status = 200): TestResponse
    {
        $raw = $this->raw([[$method, $args, 's']]);
        $raw->assertOk();
        [$name, $answer] = $raw->json('methodResponses.0');
        if ($name === 'error') {
            return self::refusal($answer);
        }
        $refused = $answer['not'.ucfirst($bucket)][$key] ?? null;
        if (is_array($refused)) {
            return self::refusal($refused);
        }
        if ($bucket === 'destroyed') {
            Assert::assertContains($key, $answer['destroyed']);

            return TestResponse::fromBaseResponse(new HttpResponse('', 204));
        }

        return self::answer((array) $answer[$bucket][$key], $status);
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     * @param  \Closure(list<array<string, mixed>>): (array<string, mixed>|TestResponse<Response>)  $shape
     */
    private function request(array $calls, \Closure $shape): TestResponse
    {
        $raw = $this->raw($calls);
        $raw->assertOk();
        $responses = [];
        foreach ((array) $raw->json('methodResponses') as [$name, $args]) {
            if ($name === 'error') {
                return self::refusal($args);
            }
            $responses[] = $args;
        }
        $body = $shape($responses);

        return $body instanceof TestResponse ? $body : self::answer($body, 200);
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     * @return list<array{0: string, 1: array<string, mixed>, 2: string}>
     */
    private function withAccount(array $calls): array
    {
        $account = $this->accountId();

        return array_map(static fn (array $call): array => [$call[0], ['accountId' => $account, ...$call[1]], $call[2]], $calls);
    }

    private function accountId(): string
    {
        $session = ($this->send)('/api/v1/jmap/session', null);
        $session->assertOk();
        $account = $session->json('primaryAccounts')[JmapCapabilities::PROJECTS] ?? null;
        Assert::assertIsString($account, 'The JMAP Session names no Projects account.');

        return $account;
    }

    /** @param array<string, mixed> $error a SetError or a method-level error */
    private static function refusal(array $error): TestResponse
    {
        $type = (string) ($error['type'] ?? 'serverFail');
        $reason = $error['wgw:reason'] ?? null;
        $status = match (true) {
            $type === 'notFound' => 404,
            $type === 'forbidden' && in_array($reason, self::CONFLICTS, true) => 409,
            $type === 'forbidden' => 403,
            $type === 'invalidProperties', $type === 'invalidArguments' => 400,
            $type === 'rateLimit' => 429,
            default => 500,
        };
        $body = ['code' => $reason ?? $type, 'detail' => (string) ($error['description'] ?? '')];
        if (isset($error['properties'])) {
            $body['properties'] = $error['properties'];
        }

        return self::answer($body, $status);
    }

    /** @param array<string, mixed> $body */
    private static function answer(array $body, int $status): TestResponse
    {
        return TestResponse::fromBaseResponse(new JsonResponse($body, $status));
    }
}
