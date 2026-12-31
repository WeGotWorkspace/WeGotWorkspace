<?php

declare(strict_types=1);

namespace Tests\Support\Drive;

use App\Services\Jmap\JmapCapabilities;
use Illuminate\Http\JsonResponse;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;

/**
 * The removed share routes (`/files/shares*`, `/files/shared-with-me`), sent as the JMAP
 * calls that replaced them (#3223), with the route's answer rebuilt from the JMAP one, so a
 * test written against the routes keeps its setup and its assertions:
 *
 *     $this->withBearer($token)->shareJmap('POST', '/api/v1/files/shares', [...])->assertCreated();
 *
 * The bearer token already set (withBearer, asUser, ...) is used, and its subject is the
 * JMAP account. A SetError or method error comes back as the route's status and `code`:
 * notFound 404 `not_found`, forbidden 403 `forbidden`, invalidProperties/invalidArguments
 * 400 `bad_request`, stateMismatch 409 `share_conflict`. A finer route code (such as
 * `team_admin_only`) is the JMAP type now. A request the JMAP endpoint refuses (401, 403
 * for a share-link guest) keeps its own status. `X-Wgw-*` headers are copied over.
 *
 * Tests of the JMAP surface itself call `/api/v1/jmap` directly.
 */
trait DriveSharesOverJmap
{
    private const SHARE_JMAP_USING = [JmapCapabilities::CORE, JmapCapabilities::FILESHARE];

    private const SHARE_JMAP_ONLY = ['isOwner', 'viaGroup', 'entry', 'fileNodeId', 'invites'];

    /** @var array<string, string> per-call headers of the share request being translated */
    private array $shareJmapHeaders = [];

    /** Whether `$uri` (with or without `/api/v1`) is one of the removed share routes. */
    public static function isRemovedShareRoute(string $uri): bool
    {
        return preg_match('#^(/api/v1)?/files/(shares|shared-with-me)([/?]|$)#', $uri) === 1;
    }

    /**
     * @param  array<string, mixed>  $data
     * @param  array<string, string>  $headers  per-call headers (the bearer of a matrix actor)
     * @return TestResponse<Response>
     */
    public function shareJmap(string $verb, string $uri, array $data = [], array $headers = []): TestResponse
    {
        $this->shareJmapHeaders = $headers;
        try {
            return $this->shareJmapTranslate($verb, $uri, $data);
        } finally {
            $this->shareJmapHeaders = [];
        }
    }

    /**
     * @param  array<string, mixed>  $data
     * @return TestResponse<Response>
     */
    private function shareJmapTranslate(string $verb, string $uri, array $data): TestResponse
    {
        $verb = strtoupper($verb);
        $parts = parse_url($uri);
        $path = preg_replace('#^/api/v1#', '', (string) ($parts['path'] ?? ''));
        parse_str((string) ($parts['query'] ?? ''), $query);
        $uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

        return match (true) {
            $verb === 'GET' && $path === '/files/shared-with-me' => $this->shareJmapSharedWithMe(),
            $verb === 'GET' && $path === '/files/shares' => $this->shareJmapOwnerList($query['path'] ?? null),
            $verb === 'POST' && $path === '/files/shares' => $this->shareJmapCreate($data),
            $verb === 'GET' && $path === '/files/shares/at-path' => $this->shareJmapAtPath($query['path'] ?? null),
            $verb === 'GET' && $path === '/files/shares/principals' => $this->shareJmapCall('FileShare/searchPrincipals', ['query' => (string) ($query['query'] ?? '')], fn (array $r): array => ['list' => $r['list']]),
            $verb === 'GET' && $path === '/files/shares/by-principal' => $this->shareJmapByPrincipal($query),
            $verb === 'POST' && $path === '/files/shares/public/revoke-all' => $this->shareJmapCall(
                'FileShare/revokePublic',
                ['path' => (string) ($query['path'] ?? '')],
                fn (array $r): array => ['revokedCount' => $r['revokedCount'], 'shareIds' => $r['shareIds']],
                legacy: true,
            ),
            (bool) preg_match('#^/files/shares/('.$uuid.')$#', $path, $m) => match ($verb) {
                'GET' => $this->shareJmapShow($m[1]),
                'PATCH' => $this->shareJmapUpdate($m[1], $data),
                'DELETE' => $this->shareJmapSet('FileShare/set', ['destroy' => [$m[1]]], 'destroyed', $m[1], 200, deleted: true),
                default => throw new \LogicException("No JMAP twin for $verb $uri"),
            },
            (bool) preg_match('#^/files/shares/('.$uuid.')/invites$#', $path, $m) => match ($verb) {
                'GET' => $this->shareJmapInvites($m[1]),
                'POST' => $this->shareJmapSet('FileShareInvite/set', ['create' => ['i' => ['shareId' => $m[1], ...$data]]], 'created', 'i', 201),
                default => throw new \LogicException("No JMAP twin for $verb $uri"),
            },
            $verb === 'POST' && (bool) preg_match('#^/files/shares/('.$uuid.')/invites/('.$uuid.')/resend$#', $path, $m) => $this->shareJmapSet('FileShareInvite/set', ['update' => [$m[2] => ['resend' => true]]], 'updated', $m[2], 200),
            $verb === 'DELETE' && (bool) preg_match('#^/files/shares/('.$uuid.')/invites/('.$uuid.')$#', $path, $m) => $this->shareJmapSet('FileShareInvite/set', ['destroy' => [$m[2]]], 'destroyed', $m[2], 200, deleted: true),
            default => throw new \LogicException("No JMAP twin for $verb $uri"),
        };
    }

    /**
     * @return TestResponse<Response>
     */
    private function shareJmapSharedWithMe(): TestResponse
    {
        return $this->shareJmapQueryGet(['isOwner' => false], function (array $share): array {
            $row = ['share' => self::shareJmapRest($share)];
            foreach (['viaGroup', 'entry', 'fileNodeId'] as $key) {
                if ($share[$key] !== null) {
                    $row[$key] = $share[$key];
                }
            }

            return $row;
        });
    }

    /**
     * @return TestResponse<Response>
     */
    private function shareJmapOwnerList(mixed $path): TestResponse
    {
        $filter = ['isOwner' => true];
        if (is_string($path) && trim($path) !== '') {
            $filter['path'] = $path;
        }

        return $this->shareJmapQueryGet($filter, self::shareJmapRest(...));
    }

    /**
     * @param  array<string, mixed>  $filter
     * @param  \Closure(array<string, mixed>): array<string, mixed>  $map
     * @return TestResponse<Response>
     */
    private function shareJmapQueryGet(array $filter, \Closure $map): TestResponse
    {
        [$responses, $error, $jmap] = $this->shareJmapRequest([
            ['FileShare/query', ['filter' => $filter], 'q'],
            ['FileShare/get', ['#ids' => ['resultOf' => 'q', 'name' => 'FileShare/query', 'path' => '/ids']], 'g'],
        ]);
        if ($error !== null) {
            return $this->shareJmapError($error, $jmap);
        }
        $list = array_map($map, $responses[1]['list']);

        return $this->shareJmapRestResponse(['list' => $list, 'data' => $list], 200, $jmap);
    }

    /**
     * @param  array<string, mixed>  $data
     * @return TestResponse<Response>
     */
    private function shareJmapCreate(array $data): TestResponse
    {
        return $this->shareJmapSet('FileShare/set', ['create' => ['s' => $data]], 'created', 's', 201);
    }

    /**
     * @return TestResponse<Response>
     */
    private function shareJmapAtPath(mixed $path): TestResponse
    {
        if (! is_string($path) || trim($path) === '') {
            return $this->shareJmapRestResponse(['code' => 'bad_request', 'message' => 'path is required.'], 400);
        }
        [$responses, $error, $jmap] = $this->shareJmapRequest([['FileSharePath/get', ['ids' => [$path]], 'p']]);
        if ($error !== null) {
            return $this->shareJmapError($error, $jmap);
        }
        if (($responses[0]['list'] ?? []) === []) {
            return $this->shareJmapRestResponse(['code' => 'forbidden', 'message' => 'Cannot share this path.'], 403, $jmap);
        }
        $view = $responses[0]['list'][0];
        unset($view['id']);

        return $this->shareJmapRestResponse($view + ['data' => $view], 200, $jmap);
    }

    /**
     * @param  array<string, mixed>  $query
     * @return TestResponse<Response>
     */
    private function shareJmapByPrincipal(array $query): TestResponse
    {
        $args = ['principal' => (string) ($query['principal'] ?? '')];
        if (isset($query['scope'])) {
            $args['scope'] = (string) $query['scope'];
        }

        return $this->shareJmapCall('FileShare/byPrincipal', $args, fn (array $r): array => [
            'list' => $r['list'],
            'principal' => $r['principal'],
            'queriedPrincipalType' => $r['queriedPrincipalType'],
            'data' => ['principal' => $r['principal'], 'queriedPrincipalType' => $r['queriedPrincipalType'], 'entries' => $r['list']],
        ]);
    }

    /**
     * The owner's share: a sharee of it is 403 and anyone else 404, as the route answered.
     *
     * @return TestResponse<Response>
     */
    private function shareJmapShow(string $shareId): TestResponse
    {
        [$share, $failure] = $this->shareJmapOwned($shareId);
        if ($failure !== null) {
            return $failure;
        }
        $rest = self::shareJmapRest($share);

        return $this->shareJmapRestResponse($rest + ['data' => $rest], 200);
    }

    /**
     * @return TestResponse<Response>
     */
    private function shareJmapInvites(string $shareId): TestResponse
    {
        [$share, $failure] = $this->shareJmapOwned($shareId);
        if ($failure !== null) {
            return $failure;
        }

        return $this->shareJmapRestResponse(['list' => $share['invites'], 'data' => $share['invites']], 200);
    }

    /**
     * @return array{0: array<string, mixed>, 1: TestResponse<Response>|null}
     */
    private function shareJmapOwned(string $shareId): array
    {
        [$responses, $error, $jmap] = $this->shareJmapRequest([['FileShare/get', ['ids' => [$shareId]], 'g']]);
        if ($error !== null) {
            return [[], $this->shareJmapError($error, $jmap)];
        }
        $share = $responses[0]['list'][0] ?? null;
        if ($share === null) {
            return [[], $this->shareJmapRestResponse(['code' => 'not_found', 'message' => 'Share not found.'], 404, $jmap)];
        }
        if ($share['isOwner'] !== true) {
            return [[], $this->shareJmapRestResponse(['code' => 'forbidden', 'message' => 'Only the share owner can manage this share.'], 403, $jmap)];
        }

        return [$share, null];
    }

    /**
     * The route merged `shareWith` entries; each becomes a `shareWith/<principal>` pointer.
     *
     * @param  array<string, mixed>  $data
     * @return TestResponse<Response>
     */
    private function shareJmapUpdate(string $shareId, array $data): TestResponse
    {
        $patch = [];
        foreach ($data as $key => $value) {
            if ($key === 'shareWith' && is_array($value)) {
                foreach ($value as $principal => $grant) {
                    $patch['shareWith/'.str_replace(['~', '/'], ['~0', '~1'], (string) $principal)] = $grant;
                }

                continue;
            }
            $patch[(string) $key] = $value;
        }

        return $this->shareJmapSet('FileShare/set', ['update' => [$shareId => $patch]], 'updated', $shareId, 200);
    }

    /**
     * @param  array<string, mixed>  $args
     * @return TestResponse<Response>
     */
    private function shareJmapSet(string $method, array $args, string $bucket, string $key, int $status, bool $deleted = false): TestResponse
    {
        [$responses, $error, $jmap] = $this->shareJmapRequest([[$method, $args, 's']]);
        if ($error !== null) {
            return $this->shareJmapError($error, $jmap);
        }
        $response = $responses[0];
        $failed = ['created' => 'notCreated', 'updated' => 'notUpdated', 'destroyed' => 'notDestroyed'][$bucket];
        if (isset($response[$failed][$key])) {
            return $this->shareJmapError($response[$failed][$key], $jmap);
        }
        if ($deleted) {
            return $this->shareJmapRestResponse(['deleted' => true, 'data' => 'Deleted'], $status, $jmap);
        }
        $object = $response[$bucket][$key];
        $rest = $method === 'FileShare/set' ? self::shareJmapRest($object) : array_diff_key($object, ['shareId' => true]);

        return $this->shareJmapRestResponse($rest + ['data' => $rest], $status, $jmap);
    }

    /**
     * @param  array<string, mixed>  $args
     * @param  \Closure(array<string, mixed>): array<string, mixed>  $map
     * @return TestResponse<Response>
     */
    private function shareJmapCall(string $method, array $args, \Closure $map, bool $legacy = false): TestResponse
    {
        [$responses, $error, $jmap] = $this->shareJmapRequest([[$method, $args, 'c']]);
        if ($error !== null) {
            return $this->shareJmapError($error, $jmap);
        }
        $body = $map($responses[0]);
        if ($legacy) {
            $body += ['data' => $body];
        } elseif (! isset($body['data']) && isset($body['list'])) {
            $body['data'] = $body['list'];
        }

        return $this->shareJmapRestResponse($body, 200, $jmap);
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     * @return array{0: list<array<string, mixed>>, 1: array<string, mixed>|null, 2: TestResponse<Response>}
     */
    private function shareJmapRequest(array $calls): array
    {
        $account = $this->shareJmapAccount();
        $calls = array_map(static fn (array $call): array => [$call[0], ['accountId' => $account] + $call[1], $call[2]], $calls);
        $response = $this->json('POST', '/api/v1/jmap', ['using' => self::SHARE_JMAP_USING, 'methodCalls' => $calls], $this->shareJmapHeaders);
        if ($response->getStatusCode() !== 200) {
            return [[], ['type' => 'http', 'status' => $response->getStatusCode()], $response];
        }
        $out = [];
        foreach ((array) $response->json('methodResponses') as $invocation) {
            if (($invocation[0] ?? null) === 'error') {
                return [[], (array) $invocation[1], $response];
            }
            $out[] = (array) $invocation[1];
        }

        return [$out, null, $response];
    }

    /** The subject of the bearer token set on this test, the JMAP account. */
    private function shareJmapAccount(): string
    {
        $header = (string) ($this->shareJmapHeaders['Authorization'] ?? $this->defaultHeaders['Authorization'] ?? '');
        $token = str_starts_with($header, 'Bearer ') ? substr($header, 7) : '';
        $segments = explode('.', $token);
        if (count($segments) < 2) {
            return 'anonymous';
        }
        $claims = json_decode((string) base64_decode(strtr($segments[1], '-_', '+/'), true), true);

        return is_array($claims) && is_string($claims['sub'] ?? null) ? $claims['sub'] : 'anonymous';
    }

    /**
     * @param  array<string, mixed>  $error
     * @param  TestResponse<Response>  $jmap
     * @return TestResponse<Response>
     */
    private function shareJmapError(array $error, TestResponse $jmap): TestResponse
    {
        if (($error['type'] ?? null) === 'http') {
            return $jmap;
        }
        [$status, $code] = match ($error['type'] ?? null) {
            'notFound' => [404, 'not_found'],
            'forbidden' => [403, 'forbidden'],
            'stateMismatch' => [409, 'share_conflict'],
            'invalidProperties', 'invalidArguments', 'invalidPatch' => [400, 'bad_request'],
            'tooLarge', 'requestTooLarge' => [413, 'too_large'],
            default => [500, 'server_error'],
        };

        return $this->shareJmapRestResponse([
            'code' => $code,
            'error' => (string) ($error['description'] ?? ''),
            'message' => (string) ($error['description'] ?? ''),
            'jmapType' => $error['type'] ?? null,
        ], $status, $jmap);
    }

    /**
     * @param  array<string, mixed>  $share
     * @return array<string, mixed>
     */
    private static function shareJmapRest(array $share): array
    {
        return array_diff_key($share, array_flip(self::SHARE_JMAP_ONLY));
    }

    /**
     * @param  array<string, mixed>  $body
     * @param  TestResponse<Response>|null  $jmap
     * @return TestResponse<Response>
     */
    private function shareJmapRestResponse(array $body, int $status, ?TestResponse $jmap = null): TestResponse
    {
        $response = new JsonResponse($body, $status);
        foreach ($jmap?->headers->all() ?? [] as $name => $values) {
            if (str_starts_with(strtolower((string) $name), 'x-wgw-')) {
                $response->headers->set((string) $name, $values);
            }
        }

        return TestResponse::fromBaseResponse($response);
    }
}
