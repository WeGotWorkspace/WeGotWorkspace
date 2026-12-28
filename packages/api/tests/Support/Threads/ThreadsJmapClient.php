<?php

declare(strict_types=1);

namespace Tests\Support\Threads;

use App\Services\Jmap\JmapCapabilities;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;
use Tests\Support\Tasks\TasksJmapResult;

/**
 * Thread helpers built on real `POST /api/v1/jmap` requests (#3224). They take the
 * bodies the removed REST thread routes took and answer in their shapes, so a test
 * keeps its assertions: a Docs thread comes back assembled (`messages`, `createdBy`,
 * reactions with `userIds`), a shared entry as the JMAP ThreadEntry, which is the REST
 * entry plus `subjectType`, `subjectId` and the null Docs properties.
 *
 * Results are {@see TasksJmapResult}: `assertSucceeded()`, `assertSetError()`, and the
 * JSON assertions of a TestResponse on the body. JMAP has no "201 vs 200": a replay of
 * a stored id works like the first post.
 */
final class ThreadsJmapClient
{
    private const USING = [JmapCapabilities::CORE, JmapCapabilities::THREADS];

    public const FILE = 'file';

    /** @var array<string, list<string|null>> */
    private array $lastHeaders = [];

    /**
     * @param  \Closure(array<string, mixed>): TestResponse<Response>  $post  posts one JMAP request body
     */
    public function __construct(
        private readonly string $accountId,
        private readonly \Closure $post,
    ) {}

    // ---- Docs files (was /files/threads?path=) -------------------------------

    /** Was `GET /files/threads`: `{list: [thread, ...]}`. */
    public function docThreads(string $path): TasksJmapResult
    {
        $read = $this->thread(self::FILE, $path);

        return $read->succeeded()
            ? new TasksJmapResult(['list' => self::assembleDocThreads($read->json('list') ?? [])], null, $read->jmap())
            : $read;
    }

    /**
     * Was `POST /files/threads`: `id`, `kind`, `body`, `changeId`, anchors.
     *
     * @param  array<string, mixed>  $payload
     */
    public function createDocThread(string $path, array $payload): TasksJmapResult
    {
        $id = (string) ($payload['id'] ?? 'c0');
        unset($payload['id']);

        return $this->docThreadAfter($path, $this->set(['create' => [$id => ['subjectType' => self::FILE, 'subjectId' => $path, ...$payload]]], 'created', $id));
    }

    /**
     * Was `POST /files/threads/{threadId}/replies`: `id`, `body`.
     *
     * @param  array<string, mixed>  $payload
     */
    public function replyDocThread(string $path, string $threadId, array $payload): TasksJmapResult
    {
        $id = (string) ($payload['id'] ?? 'c0');
        unset($payload['id']);
        $write = $this->set(['create' => [$id => ['subjectType' => self::FILE, 'subjectId' => $path, 'parentId' => $threadId, ...$payload]]], 'created', $id);

        return $write->succeeded() ? $this->docThread($path, $threadId, $write, $this->lastHeaders) : $write;
    }

    /** Was `POST /files/threads/{threadId}/reactions`. */
    public function reactDocThread(string $path, string $threadId, string $emoji): TasksJmapResult
    {
        return $this->docThreadAfter($path, $this->set(['update' => [$threadId => ['toggleReaction' => $emoji]]], 'updated', $threadId));
    }

    /**
     * Was `PATCH /files/threads/{threadId}`.
     *
     * @param  array<string, mixed>  $patch
     */
    public function patchDocThread(string $path, string $threadId, array $patch): TasksJmapResult
    {
        return $this->docThreadAfter($path, $this->set(['update' => [$threadId => $patch]], 'updated', $threadId));
    }

    // ---- Shared subjects (was /threads/{subjectType}/{subjectId}) ------------

    /** Was `GET .../entries`: `{list, state, canPost}` with every entry. */
    public function entries(string $subjectType, string $subjectId): TasksJmapResult
    {
        return $this->thread($subjectType, $subjectId);
    }

    /**
     * Was `POST .../entries`: `id`, `body`, `parentId`, `scopeId`, `mentions`.
     *
     * @param  array<string, mixed>  $payload
     */
    public function post(string $subjectType, string $subjectId, array $payload): TasksJmapResult
    {
        $id = (string) ($payload['id'] ?? 'c0');
        unset($payload['id']);

        return $this->set(['create' => [$id => ['subjectType' => $subjectType, 'subjectId' => $subjectId, ...$payload]]], 'created', $id);
    }

    /** Was `PATCH .../entries/{entryId}`. */
    public function edit(string $entryId, string $body): TasksJmapResult
    {
        return $this->set(['update' => [$entryId => ['body' => $body]]], 'updated', $entryId);
    }

    /** Was `POST .../entries/{entryId}/reactions`. */
    public function react(string $entryId, string $emoji): TasksJmapResult
    {
        return $this->set(['update' => [$entryId => ['toggleReaction' => $emoji]]], 'updated', $entryId);
    }

    /** Was `DELETE .../entries/{entryId}`: answers the tombstone. */
    public function delete(string $entryId): TasksJmapResult
    {
        $write = $this->set(['destroy' => [$entryId]], 'destroyed', $entryId);

        return $write->succeeded() ? $this->get([$entryId]) : $write;
    }

    // ---- Any subject -----------------------------------------------------------

    /**
     * ThreadEntry/query + /get for one subject: `{list, state, canPost, total}`.
     */
    public function thread(string $subjectType, string $subjectId, ?string $rootId = null): TasksJmapResult
    {
        $filter = ['subjectType' => $subjectType, 'subjectId' => $subjectId] + ($rootId === null ? [] : ['rootId' => $rootId]);
        [$responses, $error, $raw, $status] = $this->request([
            ['ThreadEntry/query', ['filter' => $filter], 'q'],
            ['ThreadEntry/get', ['#ids' => ['resultOf' => 'q', 'name' => 'ThreadEntry/query', 'path' => '/ids']], 'g'],
        ]);
        if ($error !== null) {
            return new TasksJmapResult([], $error, $raw, $status);
        }

        return new TasksJmapResult([
            'list' => $responses[1]['list'] ?? [],
            'state' => $responses[0]['queryState'] ?? null,
            'canPost' => $responses[0]['canPost'] ?? null,
            'total' => $responses[0]['total'] ?? null,
        ], null, $raw);
    }

    /**
     * ThreadEntry/queryChanges for one subject. `changed` lists the ids in `added`
     * (created or changed), as the REST `changed`.
     */
    public function changes(string $subjectType, string $subjectId, string $since): TasksJmapResult
    {
        [$args, $error, $raw, $status] = $this->call('ThreadEntry/queryChanges', [
            'filter' => ['subjectType' => $subjectType, 'subjectId' => $subjectId],
            'sinceQueryState' => $since,
        ]);
        if ($error !== null) {
            return new TasksJmapResult([], $error, $raw, $status);
        }

        return new TasksJmapResult($args + ['changed' => array_column($args['added'] ?? [], 'id')], null, $raw);
    }

    /**
     * ThreadEntry/get: `{list, notFound, state}`; the first entry is the body's root when one id is asked.
     *
     * @param  list<string>  $ids
     */
    public function get(array $ids): TasksJmapResult
    {
        $result = $this->getAnswer($ids);
        if (! $result->succeeded()) {
            return $result;
        }
        $args = (array) $result->json();
        $raw = $result->jmap();
        if (count($ids) === 1) {
            $entry = $args['list'][0] ?? null;

            return $entry === null
                ? new TasksJmapResult([], ['type' => 'notFound'], $raw)
                : new TasksJmapResult($entry, null, $raw);
        }

        return new TasksJmapResult($args, null, $raw);
    }

    /**
     * ThreadEntry/get as answered: `{list, notFound, state}`, whatever the number of ids.
     *
     * @param  list<string>  $ids
     */
    public function getAnswer(array $ids): TasksJmapResult
    {
        [$args, $error, $raw, $status] = $this->call('ThreadEntry/get', ['ids' => $ids]);

        return new TasksJmapResult($error === null ? $args : [], $error, $raw, $status);
    }

    /** ThreadEntry/changes (account-wide). */
    public function accountChanges(string $since, ?int $maxChanges = null): TasksJmapResult
    {
        [$args, $error, $raw, $status] = $this->call('ThreadEntry/changes', ['sinceState' => $since] + ($maxChanges === null ? [] : ['maxChanges' => $maxChanges]));

        return new TasksJmapResult($error === null ? $args : [], $error, $raw, $status);
    }

    /** The account state ThreadEntry/get answers. */
    public function state(): string
    {
        [$args] = $this->call('ThreadEntry/get', ['ids' => []]);

        return (string) ($args['state'] ?? '');
    }

    /**
     * One ThreadEntry/set; the result is the one object `$key` names in `$bucket`.
     *
     * @param  array<string, mixed>  $args
     */
    public function set(array $args, string $bucket, string $key): TasksJmapResult
    {
        [$response, $error, $raw, $status] = $this->call('ThreadEntry/set', $args);
        if ($error !== null) {
            return new TasksJmapResult([], $error, $raw, $status, $this->lastHeaders);
        }
        $refused = $response['not'.ucfirst($bucket)][$key] ?? null;
        if (is_array($refused)) {
            return new TasksJmapResult([], $refused, $raw, 200, $this->lastHeaders);
        }
        $object = $bucket === 'destroyed' ? ['id' => $key] : ($response[$bucket][$key] ?? null);

        return new TasksJmapResult(is_array($object) ? $object : [], null, $raw, 200, $this->lastHeaders);
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array{0: array<string, mixed>, 1: array<string, mixed>|null, 2: array<string, mixed>, 3: int}
     */
    public function call(string $method, array $args): array
    {
        [$responses, $error, $raw, $status] = $this->request([[$method, $args, 'c0']]);

        return [$responses[0] ?? [], $error, $raw, $status];
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     * @return array{0: list<array<string, mixed>>, 1: array<string, mixed>|null, 2: array<string, mixed>, 3: int}
     */
    public function request(array $calls): array
    {
        $calls = array_map(fn (array $call): array => [$call[0], ['accountId' => $this->accountId] + $call[1], $call[2]], $calls);
        $response = ($this->post)(['using' => self::USING, 'methodCalls' => $calls]);
        $this->lastHeaders = $response->headers->all();
        $raw = (array) $response->json();
        if ($response->getStatusCode() !== 200) {
            return [[], ['type' => (string) ($raw['type'] ?? 'http'), 'status' => $response->getStatusCode()] + $raw, $raw, $response->getStatusCode()];
        }
        $out = [];
        foreach ((array) ($raw['methodResponses'] ?? []) as $invocation) {
            if (! is_array($invocation)) {
                continue;
            }
            if (($invocation[0] ?? null) === 'error') {
                return [[], (array) $invocation[1], $raw, 200];
            }
            $out[] = (array) $invocation[1];
        }

        return [$out, null, $raw, 200];
    }

    /**
     * Docs threads as the REST list had them, from ThreadEntry objects in thread order.
     *
     * @param  list<array<string, mixed>>  $entries
     * @return list<array<string, mixed>>
     */
    public static function assembleDocThreads(array $entries): array
    {
        $threads = [];
        foreach ($entries as $entry) {
            $message = [
                'id' => $entry['id'],
                'body' => $entry['body'],
                'createdAt' => $entry['createdAt'],
                'author' => ['id' => $entry['author']['username'], 'name' => $entry['author']['displayName']],
            ];
            if ($entry['parentId'] !== null) {
                if (isset($threads[$entry['parentId']])) {
                    $threads[$entry['parentId']]['messages'][] = $message;
                }

                continue;
            }
            $threads[$entry['id']] = [
                'id' => $entry['id'],
                'kind' => $entry['kind'],
                'path' => $entry['subjectId'],
                'changeId' => $entry['changeId'],
                'anchorText' => $entry['anchorText'],
                'anchorFrom' => $entry['anchorFrom'],
                'anchorTo' => $entry['anchorTo'],
                'anchorOccurrence' => $entry['anchorOccurrence'],
                'createdAt' => $entry['createdAt'],
                'createdBy' => $message['author'],
                'resolved' => $entry['resolved'],
                'archived' => $entry['archived'],
                'messages' => [$message],
                'reactions' => array_map(static fn (array $r): array => ['emoji' => $r['emoji'], 'userIds' => $r['authors']], $entry['reactions']),
            ];
        }

        return array_values($threads);
    }

    /** The whole Docs thread a write touched, as the REST write answered it. */
    private function docThreadAfter(string $path, TasksJmapResult $write): TasksJmapResult
    {
        if (! $write->succeeded()) {
            return $write;
        }
        $entry = (array) $write->json();

        return $this->docThread($path, (string) ($entry['parentId'] ?? $entry['id']), $write, $this->lastHeaders);
    }

    /**
     * @param  array<string, list<string|null>>  $headers  the write's response headers
     */
    private function docThread(string $path, string $rootId, TasksJmapResult $write, array $headers): TasksJmapResult
    {
        $read = $this->thread(self::FILE, $path, $rootId);
        $thread = $read->succeeded() ? (self::assembleDocThreads($read->json('list') ?? [])[0] ?? null) : null;

        return $thread === null
            ? new TasksJmapResult([], ['type' => 'notFound'], $read->jmap())
            : new TasksJmapResult($thread, null, $write->jmap(), 200, $headers);
    }
}
