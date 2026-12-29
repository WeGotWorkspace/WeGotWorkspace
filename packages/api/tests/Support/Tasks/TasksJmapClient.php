<?php

declare(strict_types=1);

namespace Tests\Support\Tasks;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Tasks\JmapTaskMapper;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Assert;
use Symfony\Component\HttpFoundation\Response;

/**
 * REST-shaped task and task list helpers built on real `POST /api/v1/jmap`
 * requests (draft-ietf-jmap-tasks-07; #3170 chunk F). Tests that used the REST
 * task routes keep their assertions: bodies go in with REST field names and
 * come back in the REST shape.
 *
 * Name mapping (the inverse of {@see JmapTaskMapper}):
 * `taskListId` ↔ `taskListIds`, `workflowStatus` ↔ `progress`, `progress` ↔
 * `percentComplete`, `categories` ↔ `keywords`, `etag` ↔ `wgw:etag`. A task
 * list's `wgw:` vendor fields lose their prefix; `myRights` and `shareWith`
 * keep the -07 rights (`mayReadItems`, `mayWrite`, `mayUpdatePrivate`,
 * `mayShare`, `mayDelete`).
 *
 * A patch mirrors the REST merge: `participants`, `alerts` and
 * `recurrenceOverrides` entries are sent as `<map>/<id>` pointers (an entry
 * replaced, null removes it), and `shareWith` entries as `shareWith/<id>`.
 * {@see self::replace()} stands in for the REST PUT: the fields it names are
 * set as a whole, the others are left as they are (JMAP has no full replace).
 * An etag becomes `wgw:ifMatch`.
 */
final class TasksJmapClient
{
    private const USING = [JmapCapabilities::CORE, JmapCapabilities::TASKS];

    /** Maps a REST PATCH merges per entry. */
    private const ENTRY_MAPS = ['participants', 'alerts', 'recurrenceOverrides'];

    /** @var array<string, list<string|null>> the HTTP headers of the last `/jmap` response */
    private array $lastHeaders = [];

    /**
     * @param  \Closure(array<string, mixed>): TestResponse<Response>  $post  posts one JMAP request body
     */
    public function __construct(
        private readonly string $accountId,
        private readonly \Closure $post,
    ) {}

    public function accountId(): string
    {
        return $this->accountId;
    }

    // ---- Tasks -------------------------------------------------------------

    /** REST `GET /tasks/items/{id}`. */
    public function task(string $id): TasksJmapResult
    {
        [$args, $error, $raw, $status] = $this->call('Task/get', ['ids' => [$id]]);
        if ($error !== null) {
            return new TasksJmapResult([], $error, $raw, $status);
        }
        $found = self::list($args);
        if ($found === []) {
            return new TasksJmapResult([], ['type' => 'notFound'], $raw);
        }

        return new TasksJmapResult(self::restTask($found[0]), null, $raw);
    }

    /**
     * REST `GET /tasks/items?taskListId=`: `{list: [...]}`, in id order. A list
     * the account cannot read is `notFound`, as the REST 404.
     */
    public function tasksIn(string $taskListId): TasksJmapResult
    {
        $lists = $this->taskList($taskListId);
        if (! $lists->succeeded()) {
            return $lists;
        }
        [$responses, $error, $raw, $status] = $this->request([
            ['Task/query', ['filter' => ['inTaskList' => $taskListId], 'sort' => [['property' => 'id', 'isAscending' => true]]], 'q'],
            ['Task/get', ['#ids' => ['resultOf' => 'q', 'name' => 'Task/query', 'path' => '/ids']], 'g'],
        ]);
        if ($error !== null) {
            return new TasksJmapResult([], $error, $raw, $status);
        }

        return new TasksJmapResult(['list' => array_map(self::restTask(...), self::list($responses[1]))], null, $raw);
    }

    /** @return list<string> the ids of the tasks in a list, in id order */
    public function taskIdsIn(string $taskListId): array
    {
        $result = $this->tasksIn($taskListId)->assertSucceeded();

        return array_map(static fn (array $task): string => (string) $task['id'], (array) $result->json('list'));
    }

    /**
     * REST `POST /tasks/items`: a create, then the created task read back.
     *
     * @param  array<string, mixed>  $restTask
     */
    public function create(array $restTask): TasksJmapResult
    {
        [$args, $error, $raw, $status] = $this->call('Task/set', ['create' => ['c1' => self::jmapTask($restTask)]]);
        $headers = $this->lastHeaders;
        if ($error !== null) {
            return new TasksJmapResult([], $error, $raw, $status, headers: $headers);
        }
        $refused = $args['notCreated']['c1'] ?? null;
        if (is_array($refused)) {
            return new TasksJmapResult([], $refused, $raw, headers: $headers);
        }

        return $this->readBack((string) $args['created']['c1']['id'], $raw, $headers);
    }

    /**
     * REST `PATCH /tasks/items/{id}`.
     *
     * @param  array<string, mixed>  $restPatch
     */
    public function patch(string $id, array $restPatch, ?string $ifMatch = null): TasksJmapResult
    {
        return $this->update($id, self::jmapPatch($restPatch), $ifMatch);
    }

    /**
     * REST `PUT /tasks/items/{id}`: the named fields are set as a whole (maps
     * included); a `taskListIds` or `taskListId` naming another list moves the task.
     *
     * @param  array<string, mixed>  $restTask
     */
    public function replace(string $id, array $restTask, ?string $ifMatch = null): TasksJmapResult
    {
        return $this->update($id, self::jmapTask($restTask), $ifMatch);
    }

    /**
     * A Task/set update with a -07 PatchObject, as sent.
     *
     * @param  array<string, mixed>  $jmapPatch
     */
    public function update(string $id, array $jmapPatch, ?string $ifMatch = null): TasksJmapResult
    {
        $set = ['update' => [$id => $jmapPatch === [] ? new \stdClass : $jmapPatch]];
        if ($ifMatch !== null) {
            $set['wgw:ifMatch'] = [$id => $ifMatch];
        }
        [$args, $error, $raw, $status] = $this->call('Task/set', $set);
        $headers = $this->lastHeaders;
        if ($error !== null) {
            return new TasksJmapResult([], $error, $raw, $status, headers: $headers);
        }
        $refused = $args['notUpdated'][$id] ?? null;
        if (is_array($refused)) {
            return new TasksJmapResult([], $refused, $raw, headers: $headers);
        }

        return $this->readBack($id, $raw, $headers);
    }

    /** REST `DELETE /tasks/items/{id}`. */
    public function delete(string $id, ?string $ifMatch = null): TasksJmapResult
    {
        $set = ['destroy' => [$id]];
        if ($ifMatch !== null) {
            $set['wgw:ifMatch'] = [$id => $ifMatch];
        }
        [$args, $error, $raw, $status] = $this->call('Task/set', $set);
        $headers = $this->lastHeaders;
        if ($error !== null) {
            return new TasksJmapResult([], $error, $raw, $status, headers: $headers);
        }
        $refused = $args['notDestroyed'][$id] ?? null;
        if (is_array($refused)) {
            return new TasksJmapResult([], $refused, $raw, headers: $headers);
        }
        Assert::assertContains($id, (array) ($args['destroyed'] ?? []), 'Task/set did not destroy '.$id.': '.json_encode($args));

        return new TasksJmapResult([], null, $raw, headers: $headers);
    }

    /** The task's current `wgw:etag`, as the REST `etag` a later write sends as If-Match. */
    public function etag(string $id): string
    {
        $etag = $this->task($id)->assertSucceeded()->json('etag');
        Assert::assertIsString($etag);

        return $etag;
    }

    /**
     * The current `TaskList` or `Task` state, as `/get` answers it. It stands
     * in for the `newState` of REST `GET /tasks/tasklists/changes`.
     */
    public function state(string $type = 'TaskList'): string
    {
        [$args, $error] = $this->call($type.'/get', ['ids' => []]);
        Assert::assertNull($error, $type.'/get failed: '.json_encode($error));
        Assert::assertIsString($args['state'] ?? null);

        return (string) $args['state'];
    }

    // ---- Task lists ----------------------------------------------------------

    /** REST `GET /tasks/tasklists`: `{list: [...]}`. */
    public function taskLists(): TasksJmapResult
    {
        [$args, $error, $raw, $status] = $this->call('TaskList/get', []);
        if ($error !== null) {
            return new TasksJmapResult([], $error, $raw, $status);
        }

        return new TasksJmapResult(['list' => array_map(self::restTaskList(...), self::list($args))], null, $raw);
    }

    /** REST `GET /tasks/tasklists/{id}`. */
    public function taskList(string $id): TasksJmapResult
    {
        [$args, $error, $raw, $status] = $this->call('TaskList/get', ['ids' => [$id]]);
        if ($error !== null) {
            return new TasksJmapResult([], $error, $raw, $status);
        }
        $found = self::list($args);
        if ($found === []) {
            return new TasksJmapResult([], ['type' => 'notFound'], $raw);
        }

        return new TasksJmapResult(self::restTaskList($found[0]), null, $raw);
    }

    /** @return list<string> */
    public function taskListIds(): array
    {
        return array_map(static fn (array $list): string => (string) $list['id'], (array) $this->taskLists()->assertSucceeded()->json('list'));
    }

    /**
     * REST `POST /tasks/tasklists`.
     *
     * @param  array<string, mixed>  $restList
     */
    public function createTaskList(array $restList): TasksJmapResult
    {
        [$args, $error, $raw, $status] = $this->call('TaskList/set', ['create' => ['l1' => self::jmapTaskList($restList)]]);
        $headers = $this->lastHeaders;
        if ($error !== null) {
            return new TasksJmapResult([], $error, $raw, $status, headers: $headers);
        }
        $refused = $args['notCreated']['l1'] ?? null;
        if (is_array($refused)) {
            return new TasksJmapResult([], $refused, $raw, headers: $headers);
        }

        return new TasksJmapResult(self::restTaskList((array) $args['created']['l1']), null, $raw, headers: $headers);
    }

    /**
     * REST `PATCH /tasks/tasklists/{id}`. Answers the list read back; a list the
     * caller no longer holds under this id (an owner move) answers an empty body.
     *
     * @param  array<string, mixed>  $restPatch
     */
    public function updateTaskList(string $id, array $restPatch): TasksJmapResult
    {
        $patch = [];
        foreach ($restPatch as $key => $value) {
            $key = (string) $key;
            if ($key === 'shareWith' && is_array($value) && $value !== []) {
                foreach ($value as $sharee => $grant) {
                    $patch['shareWith/'.self::pointer((string) $sharee)] = $grant;
                }
            } elseif ($key === 'groupSlug') {
                $patch['wgw:groupSlug'] = $value;
            } else {
                $patch[$key] = $value;
            }
        }
        [$args, $error, $raw, $status] = $this->call('TaskList/set', ['update' => [$id => $patch === [] ? new \stdClass : $patch]]);
        $headers = $this->lastHeaders;
        if ($error !== null) {
            return new TasksJmapResult([], $error, $raw, $status, headers: $headers);
        }
        $refused = $args['notUpdated'][$id] ?? null;
        if (is_array($refused)) {
            return new TasksJmapResult([], $refused, $raw, headers: $headers);
        }
        $read = $this->taskList($id);

        return $read->succeeded() ? new TasksJmapResult((array) $read->json(), null, $raw, headers: $headers) : new TasksJmapResult([], null, $raw, headers: $headers);
    }

    /** REST `DELETE /tasks/tasklists/{id}` (`onDestroyRemoveContents` is `onDestroyRemoveTasks`). */
    public function deleteTaskList(string $id, bool $removeTasks = false): TasksJmapResult
    {
        [$args, $error, $raw, $status] = $this->call('TaskList/set', ['destroy' => [$id], 'onDestroyRemoveTasks' => $removeTasks]);
        $headers = $this->lastHeaders;
        if ($error !== null) {
            return new TasksJmapResult([], $error, $raw, $status, headers: $headers);
        }
        $refused = $args['notDestroyed'][$id] ?? null;
        if (is_array($refused)) {
            return new TasksJmapResult([], $refused, $raw, headers: $headers);
        }

        return new TasksJmapResult([], null, $raw, headers: $headers);
    }

    // ---- Raw -----------------------------------------------------------------

    /**
     * One JMAP method call with this account; answers the arguments, or the
     * method error / refused request.
     *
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

    // ---- Shapes --------------------------------------------------------------

    /**
     * A REST task body (create or PUT) with the -07 names.
     *
     * @param  array<string, mixed>  $rest
     * @return array<string, mixed>
     */
    public static function jmapTask(array $rest, bool $override = false): array
    {
        $jmap = [];
        foreach ($rest as $key => $value) {
            $key = (string) $key;
            match ($key) {
                'taskListId' => $jmap['taskListIds'] = is_string($value) ? [$value => true] : $value,
                'workflowStatus' => $jmap['progress'] = $value,
                'progress' => $jmap['percentComplete'] = $value,
                'categories' => $jmap['keywords'] = self::keywords($value),
                'recurrenceOverrides' => $jmap[$key] = is_array($value) && ! $override
                    ? array_map(static fn (mixed $patch): mixed => is_array($patch) ? self::jmapTask($patch, true) : $patch, $value)
                    : $value,
                default => $jmap[$key] = $value,
            };
        }

        return $jmap;
    }

    /**
     * A REST PATCH body as a -07 PatchObject, with the REST per-entry merge.
     *
     * @param  array<string, mixed>  $rest
     * @return array<string, mixed>
     */
    public static function jmapPatch(array $rest): array
    {
        $patch = [];
        foreach (self::jmapTask($rest) as $key => $value) {
            if (in_array($key, self::ENTRY_MAPS, true) && is_array($value) && $value !== []) {
                foreach ($value as $entryId => $entry) {
                    $patch[$key.'/'.self::pointer((string) $entryId)] = $entry;
                }

                continue;
            }
            $patch[$key] = $value;
        }

        return $patch;
    }

    /**
     * A -07 Task in the REST shape.
     *
     * @param  array<string, mixed>  $task
     * @return array<string, mixed>
     */
    public static function restTask(array $task, bool $override = false): array
    {
        $rest = [];
        foreach ($task as $key => $value) {
            match ($key) {
                'taskListIds' => $rest['taskListId'] = is_array($value) && $value !== [] ? (string) array_key_first($value) : null,
                'progress' => $rest['workflowStatus'] = $value,
                'percentComplete' => $rest['progress'] = $value,
                'keywords' => $rest['categories'] = is_array($value) ? array_map('strval', array_keys($value)) : $value,
                'wgw:etag' => $rest['etag'] = $value,
                'useDefaultAlerts' => null,
                'recurrenceOverrides' => $rest[$key] = is_array($value) && ! $override
                    ? array_map(static fn (mixed $patch): mixed => is_array($patch) ? self::restTask($patch, true) : $patch, $value)
                    : $value,
                default => $rest[$key] = $value,
            };
        }

        return $rest;
    }

    /**
     * A -07 TaskList with its `wgw:` fields unprefixed.
     *
     * @param  array<string, mixed>  $list
     * @return array<string, mixed>
     */
    public static function restTaskList(array $list): array
    {
        $rest = [];
        foreach ($list as $key => $value) {
            $rest[str_starts_with((string) $key, 'wgw:') ? substr((string) $key, 4) : (string) $key] = $value;
        }

        return $rest;
    }

    /**
     * A REST task list create body with the -07 names.
     *
     * @param  array<string, mixed>  $rest
     * @return array<string, mixed>
     */
    public static function jmapTaskList(array $rest): array
    {
        $jmap = [];
        foreach ($rest as $key => $value) {
            $jmap[$key === 'groupSlug' ? 'wgw:groupSlug' : (string) $key] = $value;
        }

        return $jmap;
    }

    /**
     * @param  array<string, mixed>  $raw
     * @param  array<string, list<string|null>>  $headers  the write's HTTP headers
     */
    private function readBack(string $id, array $raw, array $headers): TasksJmapResult
    {
        $read = $this->task($id);
        Assert::assertTrue($read->succeeded(), 'The written task '.$id.' does not read back: '.json_encode($read->error()));

        return new TasksJmapResult((array) $read->json(), null, $raw, headers: $headers);
    }

    /**
     * @param  array<string, mixed>  $args
     * @return list<array<string, mixed>>
     */
    private static function list(array $args): array
    {
        return array_values(array_filter((array) ($args['list'] ?? []), is_array(...)));
    }

    private static function keywords(mixed $categories): mixed
    {
        if (! is_array($categories) || ! array_is_list($categories)) {
            return $categories;
        }
        if ($categories === []) {
            return null;
        }

        return array_fill_keys(array_map('strval', $categories), true);
    }

    /** One RFC 6901 pointer segment. */
    private static function pointer(string $segment): string
    {
        return str_replace(['~', '/'], ['~0', '~1'], $segment);
    }
}
