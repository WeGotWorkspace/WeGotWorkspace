<?php

declare(strict_types=1);

namespace Tests\Support\Contract;

/**
 * The conventions every operation in the served OpenAPI document follows
 * (#3084).
 *
 * Each rule returns the keys of what breaks it. Existing breaks sit in
 * spec-conventions-baseline.json, which may only shrink:
 * tests/Architecture/SpecConventionsTest.php fails on a new break and on a
 * baseline entry that no longer breaks the rule.
 */
final class SpecConventions
{
    public const BASELINE = __DIR__.'/spec-conventions-baseline.json';

    public const RULES = [
        'operation-id' => 'Give the operation a unique "operationId" (camelCase verb + noun, e.g. listTaskItems).',
        'response-schema' => 'Give each 2xx response except 204 a "content" entry with a "schema" (a $ref into openapi/schemas/**).',
        'error-schema' => 'Give each 4xx/5xx response the shared error body, problem details on application/problem+json: "$ref": "#/components/responses/…" or a schema that is, or extends with allOf, "#/components/schemas/ProblemDetails" (#3142).',
        'precondition-header' => 'An operation that can answer 412 or 428 declares the precondition it reads as a header parameter: If-Match (or If-None-Match).',
        'list-key' => 'Return a list as an object with the items under "list" (plus nextCursor when paged), not a bare array or a key per resource. If this GET returns one resource (not a list), add it to SpecConventions::NOT_LISTS instead.',
        'enum' => 'Give this string field its fixed set of values as an "enum" (or a $ref to a schema that has one).',
        'enum-case' => 'Write our own enum values in lowercase snake_case, like error codes (#3140). A value a standard fixes (iCalendar, JSContact, JOSE, OAuth) goes in SpecConventions::STANDARD_ENUM_VALUES; an old value kept for one release goes under a schema marked "deprecated": true.',
        'nullable' => 'Write a field that can be null as "type": ["string", "null"] (OpenAPI 3.1). The 3.0 keyword "nullable" is ignored by 3.1 validators and generators.',
        'path-parameter' => 'Name a path parameter after its thing: {projectId}, {taskId} for an id, {teamSlug} for a slug. A value that is not an id keeps its own name only if SpecConventions::NAMED_PATH_PARAMETERS lists it.',
        'date-time' => 'Send a moment as an ISO 8601 UTC string with "format": "date-time" (a date alone: "format": "date"). Name it …At on our own objects; JSContact and JSCalendar objects keep created/updated, and the completed time of a task is a moment too. A Unix number may stay only while it is marked "deprecated" next to its ISO replacement. A wall-clock start/end/due is not a moment: it refers to JmapLocalDateTime and travels with its timeZone (RFC 8984), never converted to UTC; a clock time of day has a "pattern".',
        'data-wrapper' => 'Return one resource as itself, not wrapped in {"data": …}; a list goes under "list". Metadata goes in headers (ETag, Deprecation, Link). While clients move, keep the old "data" next to the fields, marked "deprecated".',
        'camel-case' => 'Name a field or query parameter of our own in camelCase (dbDriver, modifiedFrom). OAuth and OpenID Connect fields keep their RFC names if SpecConventions::STANDARD_SNAKE_CASE lists them. While clients move, keep the old name next to the new one, marked "deprecated".',
        'paging' => 'Page a list with the "cursor" query parameter and a "nextCursor" field (null at the end); what the cursor holds is up to the server. A /changes feed answers "newState" and "hasMoreChanges". Old paging names (offset, before, hasMore, nextBefore) may stay one release, marked "deprecated".',
        'status-code' => 'Answer by meaning (#3143): a create → 201 with the new resource; nothing to return → 204, never an {"ok": true} *OkResponse body, and no "ok" next to real data (SpecConventions::OK_AS_RESULT lists an "ok" that is a result and can be false); a background job started → 202; anything else → 200. A create* POST that answers without 201 on purpose (it issues a token, returns what already exists, returns the parent, or has nothing to return) goes in SpecConventions::CREATE_WITHOUT_201 with its reason.',
    ];

    /** Query parameters and answer fields of paging styles other than cursor/nextCursor (#3141). */
    private const OTHER_PAGING_PARAMETERS = ['offset', 'before', 'after', 'page'];

    private const OTHER_PAGING_FIELDS = ['hasMore', 'nextBefore', 'nextOffset', 'offset', 'nextPage'];

    /**
     * Field names that OAuth 2.0 (RFC 6749, 7591, 7636) and OpenID Connect
     * define in snake_case; everything else of ours is camelCase (#3134).
     */
    private const STANDARD_SNAKE_CASE = [
        'access_token', 'refresh_token', 'id_token', 'expires_in', 'token_type', 'grant_type', 'code_verifier',
        'code_challenge', 'code_challenge_method', 'response_type', 'client_id', 'client_secret', 'redirect_uri',
        'redirect_uris', 'post_logout_redirect_uris', 'backchannel_logout_uri',
    ];

    /**
     * Path parameters that are not an id or a slug of one thing (#3134).
     * The last three are the JMAP event source URL template (RFC 8620 section 7.3).
     */
    private const NAMED_PATH_PARAMETERS = ['username', 'name', 'token', 'secret', 'subjectType', 'challenge', 'types', 'closeafter', 'ping'];

    /** The error body of an application/problem+json response (RFC 9457). */
    private const PROBLEM_SCHEMA = '#/components/schemas/ProblemDetails';

    /** String fields whose values are a fixed set. Start with these; add names as fields are cleaned up. */
    private const ENUM_FIELDS = ['workflowStatus', 'status', 'role', 'kind', 'visibility', 'priority', 'permission', 'access'];

    /** Enum values a standard fixes, so they keep its spelling (#3134 decision 7). */
    private const STANDARD_ENUM_VALUES = [
        'needs-action', 'in-process', // iCalendar PARTSTAT / JSCalendar progress
        'REQUEST', 'REPLY', 'CANCEL', 'ADD', 'REFRESH', 'COUNTER', 'DECLINECOUNTER', 'PUBLISH', // iTIP methods (RFC 5546)
        'freeBusy', 'postOfficeBox', // JSContact (RFC 9553)
        'Task', // JSCalendar @type (RFC 8984)
        'EC', 'ES384', 'P-384', // JOSE (RFC 7517, 7518)
        'Bearer', // OAuth token_type (RFC 6750)
    ];

    /** GETs that return one resource with an array field, not a list. */
    private const NOT_LISTS = [
        'GET /.well-known/jwks.json', // RFC 7517: a JWK Set is { "keys": [...] }.
        'GET /admin/security-policy',
        'GET /admin/storage', // one resource with a per-kind breakdown
        'GET /calendars/working-hours',
        'GET /capabilities',
        'GET /settings/state',
    ];

    /**
     * Answers whose "ok" is a result that can be false, not a repeat of the status code.
     */
    private const OK_AS_RESULT = [
        'POST /admin/search/jobs', // the reindex job's outcome
        'POST /admin/update-jobs', // the update run's outcome
        'POST /installer/action', // a wizard step's outcome, shown next to its error
    ];

    /**
     * create* POSTs that answer without 201 on purpose, with the reason (#3143).
     */
    private const CREATE_WITHOUT_201 = [
        'createAuthToken', 'createNativeToken', 'createAuthGuestSession', 'createFilesShareSession', // issue tokens: an OAuth token answer is 200 (RFC 6749 §5.1)
        'createFilesRoom', // resolves the existing collab room of a document
        'createLinkPreview', // the same link answers the same stored preview
        'createChatChannelFileAccess', // a read-only check
        'createFilesVersionCheckpoint', // a checkpoint sent again answers the version stored the first time
        'createFilesStar', // starring twice is the same star; answers the node
        'createSettingsTotp', // starts a setup; nothing exists until it is confirmed
        'createCalendarRsvp', // a reply to an existing invitation
        'createAdminUser', 'createAdminGroup', // answer 204: the old body was only {ok: true}; #3143 adds no fields
        'createAuthGuestSignInLink', 'createAuthPasswordReset', // the same 204 for every address, so nothing leaks
        'createCspReport', // a report sink
        'createNotesItemStar', // starring twice is the same star, like createFilesStar
        'createThreadEntryReaction', 'createFilesThreadReaction', 'createChatMessageReaction', 'createFilesThreadReply', // answer the parent with the reaction or reply in it
    ];

    private const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

    /** Fields a list answer may carry next to its items. */
    private const PAGING_FIELDS = ['nextCursor', 'nextBefore', 'total', 'state', 'since', 'queryState', 'position', 'limit', 'hasMore'];

    /**
     * The baseline after a rewrite: per rule only entries that are still
     * broken. A break the baseline does not list is never added.
     *
     * @param  array<string, list<string>>  $baseline
     * @param  array<string, list<string>>  $violations
     * @return array<string, list<string>>
     */
    public static function shrink(array $baseline, array $violations): array
    {
        $shrunk = [];
        foreach ($violations as $rule => $keys) {
            $kept = array_values(array_intersect($baseline[$rule] ?? [], $keys));
            sort($kept);
            $shrunk[$rule] = $kept;
        }

        return $shrunk;
    }

    /** @param  array<string, mixed>  $doc */
    public function __construct(private readonly array $doc) {}

    /**
     * @return array<string, list<string>> rule => sorted keys that break it
     */
    public function violations(): array
    {
        $found = array_fill_keys(array_keys(self::RULES), []);
        $operationIds = [];

        foreach ($this->operations() as [$key, $method, $op, $pathParameters]) {
            $id = $op['operationId'] ?? null;
            if (! is_string($id) || $id === '' || isset($operationIds[$id])) {
                $found['operation-id'][] = $key;
            }
            if (is_string($id)) {
                $operationIds[$id] = true;
            }

            $responses = is_array($op['responses'] ?? null) ? $op['responses'] : [];
            foreach ($responses as $status => $response) {
                $status = (string) $status;
                $response = $this->resolve($response);
                if ($status[0] === '2' && $status !== '204' && ! $this->hasSchema($response)) {
                    $found['response-schema'][] = "{$key} {$status}";
                }
                if ($status[0] === '2' && $this->isDataWrapper($response)) {
                    $found['data-wrapper'][] = "{$key} {$status}";
                }
                if (in_array($status[0], ['4', '5'], true) && ! $this->isErrorBody($responses[$status])) {
                    $found['error-schema'][] = "{$key} {$status}";
                }
            }

            foreach ($responses as $status => $response) {
                foreach ($this->resolve($response)['content'] ?? [] as $media) {
                    if (preg_match('~/([A-Za-z]*OkResponse)$~', (string) ($media['schema']['$ref'] ?? ''), $ok) === 1) {
                        $found['status-code'][] = "{$key} {$status} {$ok[1]}";
                    } elseif (array_keys($this->topLevelProperties($media['schema'] ?? null)) === ['ok']) {
                        $found['status-code'][] = "{$key} {$status} ok-only body";
                    } elseif (((string) $status)[0] === '2' && isset($this->topLevelProperties($media['schema'] ?? null)['ok']) && ! in_array($key, self::OK_AS_RESULT, true)) {
                        $found['status-code'][] = "{$key} {$status} ok field";
                    }
                }
            }
            $successes = array_values(array_filter(array_map('strval', array_keys($responses)), fn (string $status) => $status[0] === '2'));
            if ($method === 'post' && is_string($id) && str_starts_with($id, 'create') && $successes !== [] && array_intersect(['201', '202'], $successes) === [] && ! in_array($id, self::CREATE_WITHOUT_201, true)) {
                $found['status-code'][] = "{$key} create without 201";
            }
            if ($method === 'post' && preg_match('~/[a-z-]*jobs$~', $key) === 1 && ! in_array('202', $successes, true)) {
                $found['status-code'][] = "{$key} job start without 202";
            }

            if ((isset($responses['412']) || isset($responses['428'])) && ! $this->declaresPrecondition($op, $pathParameters)) {
                $found['precondition-header'][] = $key;
            }

            if ($method === 'get' && ! str_ends_with($key, '}') && ! in_array($key, self::NOT_LISTS, true) && $this->listWithoutListKey($this->resolve($responses['200'] ?? null))) {
                $found['list-key'][] = $key;
            }

            foreach ($responses as $status => $response) {
                foreach ($this->resolve($response)['content'] ?? [] as $media) {
                    if (is_array($media['schema'] ?? null) && ! isset($media['schema']['$ref'])) {
                        $this->enumBreaks($media['schema'], "{$key} {$status}", $found['enum']);
                        $this->nullableBreaks($media['schema'], "{$key} {$status}", $found['nullable']);
                        $this->dateTimeBreaks($media['schema'], "{$key} {$status}", $found['date-time']);
                        $this->snakeCaseBreaks($media['schema'], "{$key} {$status}", $found['camel-case']);
                    }
                }
            }
            foreach ($this->resolve($op['requestBody'] ?? null)['content'] ?? [] as $media) {
                if (is_array($media['schema'] ?? null)) {
                    $this->nullableBreaks($media['schema'], "{$key} body", $found['nullable']);
                    $this->enumCaseBreaks($media['schema'], "{$key} body", $found['enum-case']);
                    $this->dateTimeBreaks($media['schema'], "{$key} body", $found['date-time']);
                    $this->snakeCaseBreaks($media['schema'], "{$key} body", $found['camel-case']);
                }
            }
            foreach ($op['parameters'] ?? [] as $parameter) {
                $parameter = $this->resolve($parameter);
                if (($parameter['in'] ?? null) === 'query' && in_array($parameter['name'] ?? null, self::OTHER_PAGING_PARAMETERS, true) && ! ($parameter['deprecated'] ?? false)) {
                    $found['paging'][] = "{$key} query {$parameter['name']}";
                }
            }
            if ($method === 'get') {
                $fields = $this->topLevelProperties($this->resolve($responses['200'] ?? null)['content']['application/json']['schema'] ?? null);
                foreach (self::OTHER_PAGING_FIELDS as $field) {
                    if (isset($fields[$field]) && ! ($fields[$field]['deprecated'] ?? false)) {
                        $found['paging'][] = "{$key} 200 {$field}";
                    }
                }
                if (isset($fields['newState']) && ! isset($fields['hasMoreChanges'])) {
                    $found['paging'][] = "{$key} 200 without hasMoreChanges";
                }
            }
            foreach ($op['parameters'] ?? [] as $parameter) {
                $parameter = $this->resolve($parameter);
                $name = $parameter['name'] ?? null;
                if (is_string($name) && in_array($parameter['in'] ?? null, ['query', 'cookie'], true) && $this->isSnakeCase($name) && ! ($parameter['deprecated'] ?? false)) {
                    $found['camel-case'][] = "{$key} {$parameter['in']} {$name}";
                }
            }
            foreach ($responses as $status => $response) {
                foreach ($this->resolve($response)['content'] ?? [] as $media) {
                    if (is_array($media['schema'] ?? null)) {
                        $this->enumCaseBreaks($media['schema'], "{$key} {$status}", $found['enum-case']);
                    }
                }
            }
            foreach ($op['parameters'] ?? [] as $parameter) {
                $parameter = $this->resolve($parameter);
                if (($parameter['in'] ?? null) === 'query' && is_array($parameter['schema'] ?? null) && empty($parameter['deprecated'])) {
                    $this->enumCaseBreaks($parameter['schema'], "{$key} ?{$parameter['name']}", $found['enum-case']);
                }
            }
        }
        foreach (array_keys($this->doc['paths'] ?? []) as $path) {
            preg_match_all('/\{([^}]+)\}/', (string) $path, $matches);
            foreach ($matches[1] as $parameter) {
                if (! preg_match('/^[a-z][A-Za-z0-9]*(Id|Slug)$/', $parameter) && ! in_array($parameter, self::NAMED_PATH_PARAMETERS, true)) {
                    $found['path-parameter'][] = "{$path} {$parameter}";
                }
            }
        }
        foreach ($this->doc['components']['schemas'] ?? [] as $name => $schema) {
            if (is_array($schema)) {
                $this->enumCaseBreaks($schema, (string) $name, $found['enum-case']);
                $this->enumBreaks($schema, (string) $name, $found['enum']);
                $this->nullableBreaks($schema, (string) $name, $found['nullable']);
                $this->dateTimeBreaks($schema, (string) $name, $found['date-time']);
                $this->snakeCaseBreaks($schema, (string) $name, $found['camel-case']);
            }
        }

        foreach ($found as &$keys) {
            $keys = array_values(array_unique($keys));
            sort($keys);
        }

        return $found;
    }

    /**
     * Count only (#3084 non-goal): schema properties without a description.
     */
    public function undescribedProperties(): int
    {
        $count = 0;
        $walk = function (mixed $schema) use (&$walk, &$count): void {
            if (! is_array($schema)) {
                return;
            }
            foreach ($schema['properties'] ?? [] as $property) {
                if (is_array($property) && ! isset($property['$ref']) && ! isset($property['description'])) {
                    $count++;
                }
                $walk($property);
            }
            $walk($schema['items'] ?? null);
            foreach (['allOf', 'oneOf', 'anyOf'] as $combinator) {
                foreach ($schema[$combinator] ?? [] as $part) {
                    $walk($part);
                }
            }
        };
        foreach ($this->doc['components']['schemas'] ?? [] as $schema) {
            $walk($schema);
        }

        return $count;
    }

    /**
     * @return iterable<array{0: string, 1: string, 2: array<string, mixed>, 3: list<mixed>}>
     */
    private function operations(): iterable
    {
        foreach ($this->doc['paths'] ?? [] as $path => $item) {
            if (! is_array($item)) {
                continue;
            }
            $pathParameters = is_array($item['parameters'] ?? null) ? array_values($item['parameters']) : [];
            foreach (self::METHODS as $method) {
                if (is_array($item[$method] ?? null)) {
                    yield [strtoupper($method).' '.$path, $method, $item[$method], $pathParameters];
                }
            }
        }
    }

    /**
     * @return array<string, mixed>
     */
    private function resolve(mixed $node, int $depth = 0): array
    {
        if (! is_array($node)) {
            return [];
        }
        $ref = $node['$ref'] ?? null;
        if (! is_string($ref) || $depth > 8 || ! str_starts_with($ref, '#/')) {
            return $node;
        }
        $target = $this->doc;
        foreach (explode('/', substr($ref, 2)) as $part) {
            $target = is_array($target) ? ($target[str_replace(['~1', '~0'], ['/', '~'], $part)] ?? null) : null;
        }

        return $this->resolve($target, $depth + 1);
    }

    /** @param  array<string, mixed>  $response */
    private function hasSchema(array $response): bool
    {
        foreach ($response['content'] ?? [] as $media) {
            if (is_array($media) && is_array($media['schema'] ?? null)) {
                return true;
            }
        }

        return false;
    }

    /**
     * Whether a response documents the shared error body: ProblemDetails (or a
     * schema extending it with allOf) on application/problem+json (#3142).
     */
    public function isErrorBody(mixed $response): bool
    {
        $resolved = $this->resolve($response);
        $content = is_array($resolved['content'] ?? null) ? $resolved['content'] : [];
        if ($content === []) {
            return false;
        }
        foreach ($content as $type => $media) {
            if ($type !== 'application/problem+json' || ! is_array($media) || ! $this->isErrorSchema($media['schema'] ?? null, self::PROBLEM_SCHEMA)) {
                return false;
            }
        }

        return true;
    }

    private function isErrorSchema(mixed $schema, string $shape, int $depth = 0): bool
    {
        if (! is_array($schema) || $depth > 8) {
            return false;
        }
        if (($schema['$ref'] ?? null) === $shape) {
            return true;
        }
        if (isset($schema['$ref'])) {
            return $this->isErrorSchema($this->resolve($schema), $shape, $depth + 1);
        }
        foreach ($schema['allOf'] ?? [] as $part) {
            if ($this->isErrorSchema($part, $shape, $depth + 1)) {
                return true;
            }
        }

        return false;
    }

    /**
     * @param  array<string, mixed>  $op
     * @param  list<mixed>  $pathParameters
     */
    private function declaresPrecondition(array $op, array $pathParameters): bool
    {
        foreach ([...$pathParameters, ...($op['parameters'] ?? [])] as $parameter) {
            $parameter = $this->resolve($parameter);
            if (($parameter['in'] ?? null) === 'header'
                && in_array(strtolower((string) ($parameter['name'] ?? '')), ['if-match', 'if-none-match'], true)) {
                return true;
            }
        }

        return false;
    }

    /**
     * A JSON list answer: a bare array, or an object (inside a one-field `data`
     * envelope or not) with exactly one array-of-objects field besides paging
     * fields, under a key other than `list`. Sibling metadata fields do not
     * exempt it.
     *
     * @param  array<string, mixed>  $response
     */
    private function listWithoutListKey(array $response): bool
    {
        $schema = $this->resolve($response['content']['application/json']['schema'] ?? null);
        if ($schema === []) {
            return false;
        }
        if (array_keys($schema['properties'] ?? []) === ['data']) {
            $schema = $this->resolve($schema['properties']['data']);
        }
        if ($this->typeOf($schema) === 'array') {
            return true;
        }
        $lists = [];
        foreach ($schema['properties'] ?? [] as $name => $property) {
            $name = (string) $name;
            // A deprecated key is an old name kept for one release (#3120); only the live keys count.
            if (is_array($property) && ($property['deprecated'] ?? false) === true) {
                continue;
            }
            $property = $this->resolve($property);
            if (! in_array($name, self::PAGING_FIELDS, true)
                && $this->typeOf($property) === 'array'
                && $this->typeOf($this->resolve($property['items'] ?? null)) === 'object') {
                $lists[] = $name;
            }
        }

        return count($lists) === 1 && $lists[0] !== 'list';
    }

    /**
     * @param  array<string, mixed>  $schema
     * @param  list<string>  $found
     */
    private function enumBreaks(array $schema, string $at, array &$found): void
    {
        foreach ($schema['properties'] ?? [] as $name => $property) {
            if (! is_array($property)) {
                continue;
            }
            if (in_array($name, self::ENUM_FIELDS, true) && $this->typeOf($property) === 'string'
                && ! isset($property['enum']) && ! isset($property['const']) && ! isset($property['$ref'])) {
                $found[] = "{$at}.{$name}";
            }
            $this->enumBreaks($property, "{$at}.{$name}", $found);
        }
        if (is_array($schema['items'] ?? null)) {
            $this->enumBreaks($schema['items'], "{$at}[]", $found);
        }
        foreach (['allOf', 'oneOf', 'anyOf'] as $combinator) {
            foreach ($schema[$combinator] ?? [] as $index => $part) {
                if (is_array($part)) {
                    $this->enumBreaks($part, "{$at}.{$combinator}[{$index}]", $found);
                }
            }
        }
    }

    /**
     * Own enum values outside snake_case. Paths, media types and schemas
     * marked deprecated are not ours to rename.
     *
     * @param  array<mixed>  $schema
     * @param  list<string>  $found
     */
    private function enumCaseBreaks(array $schema, string $at, array &$found): void
    {
        if (! empty($schema['deprecated'])) {
            return;
        }
        foreach (is_array($schema['enum'] ?? null) ? $schema['enum'] : [] as $value) {
            if (is_string($value) && ! str_starts_with($value, '/') && preg_match('#^(application|audio|font|image|message|model|multipart|text|video)/[a-z0-9.+-]+$#', $value) !== 1
                && ! in_array($value, self::STANDARD_ENUM_VALUES, true)
                && preg_match('/^[a-z0-9]+(_[a-z0-9]+)*$/', $value) !== 1) {
                $found[] = "{$at} {$value}";
            }
        }
        foreach ($schema as $key => $child) {
            if (! is_array($child) || in_array($key, ['enum', 'example', 'examples', 'default', '$ref'], true)) {
                continue;
            }
            if ($key === 'properties') {
                foreach ($child as $name => $property) {
                    if (is_array($property)) {
                        $this->enumCaseBreaks($property, "{$at}.{$name}", $found);
                    }
                }
            } elseif ($key === 'items') {
                $this->enumCaseBreaks($child, "{$at}[]", $found);
            } else {
                $this->enumCaseBreaks($child, is_int($key) ? "{$at}[{$key}]" : "{$at}.{$key}", $found);
            }
        }
    }

    /**
     * A property named like a time (…At, created, updated, modified, time) that
     * is not an ISO string with a date-time or date format.
     *
     * @param  array<mixed>  $schema
     * @param  list<string>  $found
     */
    private function dateTimeBreaks(array $schema, string $at, array &$found): void
    {
        foreach ($schema as $key => $child) {
            if (! is_array($child) || $key === 'enum' || $key === 'example' || $key === 'examples' || $key === 'default') {
                continue;
            }
            if ($key === 'properties') {
                foreach ($child as $name => $property) {
                    if (! is_array($property)) {
                        continue;
                    }
                    if (preg_match('/^(\w+At|created|updated|modified|time)$/', (string) $name) && ! ($property['deprecated'] ?? false) && ! isset($property['$ref'])) {
                        $types = (array) ($property['type'] ?? []);
                        $format = $property['format'] ?? null;
                        // JMAP /set and /changes answer created/updated as id lists or maps (RFC 8620).
                        $isCollection = in_array('array', $types, true) || in_array('object', $types, true);
                        if ($types !== [] && ! $isCollection && (! in_array('string', $types, true) || ! in_array($format, ['date-time', 'date'], true))) {
                            $found[] = "{$at}.{$name}";
                        }
                    }
                    // A start/end/due says which kind of time it is: a JmapLocalDateTime (with its
                    // timeZone), a UTC moment ("format"), or a clock time ("pattern").
                    if (in_array($name, ['start', 'end', 'due'], true) && ! $this->saysWhichTime($property)) {
                        $found[] = "{$at}.{$name}";
                    }
                    // A completed string is the moment the task was done (iCalendar COMPLETED is UTC).
                    if ($name === 'completed' && in_array('string', (array) ($property['type'] ?? []), true) && ! $this->saysWhichTime($property)) {
                        $found[] = "{$at}.{$name}";
                    }
                    $this->dateTimeBreaks($property, "{$at}.{$name}", $found);
                }
            } elseif ($key === 'items') {
                $this->dateTimeBreaks($child, "{$at}[]", $found);
            } else {
                $this->dateTimeBreaks($child, is_int($key) ? "{$at}[{$key}]" : "{$at}.{$key}", $found);
            }
        }
    }

    /**
     * A time says which kind it is: its own "format" or "pattern", or a $ref, allOf,
     * anyOf or oneOf option that does (JmapLocalDateTime counts: its timeZone says how to read it).
     *
     * @param  array<mixed>  $property
     */
    private function saysWhichTime(array $property, int $depth = 0): bool
    {
        if ($depth > 5) {
            return false;
        }
        if (isset($property['format']) || isset($property['pattern'])) {
            return true;
        }
        if (isset($property['$ref'])) {
            if (str_ends_with((string) $property['$ref'], '/JmapLocalDateTime')) {
                return true;
            }

            return $this->saysWhichTime($this->resolve($property), $depth + 1);
        }
        foreach (['allOf', 'anyOf', 'oneOf'] as $keyword) {
            foreach ((array) ($property[$keyword] ?? []) as $option) {
                if (is_array($option) && $this->saysWhichTime($option, $depth + 1)) {
                    return true;
                }
            }
        }

        return false;
    }

    /**
     * The properties of a schema at its top level, through $ref and allOf.
     *
     * @return array<string, array<mixed>>
     */
    private function topLevelProperties(mixed $schema, int $depth = 0): array
    {
        $schema = $this->resolve($schema);
        if ($depth > 5) {
            return [];
        }
        $out = [];
        foreach ($schema['properties'] ?? [] as $name => $property) {
            $out[(string) $name] = is_array($property) ? $this->resolve($property) + $property : [];
        }
        foreach ($schema['allOf'] ?? [] as $part) {
            $out += $this->topLevelProperties($part, $depth + 1);
        }

        return $out;
    }

    private function isSnakeCase(string $name): bool
    {
        return str_contains($name, '_') && ! in_array($name, self::STANDARD_SNAKE_CASE, true);
    }

    /**
     * A live (not deprecated) property whose name has an underscore and is not
     * an OAuth or OpenID Connect field.
     *
     * @param  array<mixed>  $schema
     * @param  list<string>  $found
     */
    private function snakeCaseBreaks(array $schema, string $at, array &$found): void
    {
        foreach ($schema as $key => $child) {
            if (! is_array($child) || in_array($key, ['enum', 'example', 'examples', 'default', 'required', 'discriminator'], true)) {
                continue;
            }
            if ($key === 'properties') {
                foreach ($child as $name => $property) {
                    if (! is_array($property)) {
                        continue;
                    }
                    if ($this->isSnakeCase((string) $name) && ! ($property['deprecated'] ?? false)) {
                        $found[] = "{$at}.{$name}";
                    }
                    $this->snakeCaseBreaks($property, "{$at}.{$name}", $found);
                }
            } elseif ($key === 'items') {
                $this->snakeCaseBreaks($child, "{$at}[]", $found);
            } else {
                $this->snakeCaseBreaks($child, is_int($key) ? "{$at}[{$key}]" : "{$at}.{$key}", $found);
            }
        }
    }

    /** A 2xx body whose only field is a live (not deprecated) "data". */
    private function isDataWrapper(array $response): bool
    {
        foreach ($response['content'] ?? [] as $media) {
            $schema = $this->resolve($media['schema'] ?? null);
            $properties = is_array($schema['properties'] ?? null) ? $schema['properties'] : [];
            if (array_keys($properties) === ['data'] && ! ($this->resolve($properties['data'])['deprecated'] ?? $properties['data']['deprecated'] ?? false)) {
                return true;
            }
        }

        return false;
    }

    /**
     * @param  array<mixed>  $schema
     * @param  list<string>  $found
     */
    private function nullableBreaks(array $schema, string $at, array &$found): void
    {
        if (array_key_exists('nullable', $schema)) {
            $found[] = $at;
        }
        foreach ($schema as $key => $child) {
            if (! is_array($child) || $key === 'enum' || $key === 'example' || $key === 'examples' || $key === 'default') {
                continue;
            }
            if ($key === 'properties') {
                foreach ($child as $name => $property) {
                    if (is_array($property)) {
                        $this->nullableBreaks($property, "{$at}.{$name}", $found);
                    }
                }
            } elseif ($key === 'items') {
                $this->nullableBreaks($child, "{$at}[]", $found);
            } else {
                $this->nullableBreaks($child, is_int($key) ? "{$at}[{$key}]" : "{$at}.{$key}", $found);
            }
        }
    }

    /** @param  array<string, mixed>  $schema */
    private function typeOf(array $schema): ?string
    {
        $type = $schema['type'] ?? null;
        if (is_array($type)) {
            $type = array_values(array_filter($type, static fn (mixed $t): bool => $t !== 'null'))[0] ?? null;
        }

        return is_string($type) ? $type : null;
    }
}
