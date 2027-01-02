<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods\Concerns;

use App\Exceptions\ApiHttpException;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Snapshots\JmapSnapshotChanges;

/**
 * `/get`, `/changes`, `/query` and `/queryChanges` over a list the server
 * computes on request (#3228), with {@see JmapSnapshotChanges} for the diffs.
 * A read is `{state, list}`: every record in result order, each with an `id`.
 */
trait ServesComputedList
{
    use HandlesGetArguments;
    use HandlesQueryArguments;
    use ValidatesChangesArguments;

    /**
     * @param  array<string, mixed>  $args
     * @param  array{state: string, list: list<array<string, mixed>>}  $read
     * @return array<string, mixed>
     */
    private function computedGet(string $username, array $args, array $read): array
    {
        $projection = $this->getProjection($args);
        $ids = $this->requestedIds($args);
        $byId = array_column($read['list'], null, 'id');
        if ($ids === null) {
            $this->guardGetAllBound($read['list']);
            $found = $read['list'];
            $notFound = [];
        } else {
            $found = array_values(array_filter(array_map(static fn (string $id): ?array => $byId[$id] ?? null, $ids)));
            $notFound = array_values(array_filter($ids, static fn (string $id): bool => ! isset($byId[$id])));
        }

        return [
            'accountId' => $username,
            'state' => $read['state'],
            'list' => array_map($projection->apply(...), $found),
            'notFound' => $notFound,
        ];
    }

    /**
     * @param  array<string, mixed>  $args
     * @param  array{state: string, list: list<array<string, mixed>>}  $read
     * @return array<string, mixed>
     */
    private function computedChanges(string $type, string $username, array $args, array $read): array
    {
        return JmapSnapshotChanges::changes($type, $username, $this->sinceState($args), $read['state'], $read['list']);
    }

    /**
     * An unfiltered query in server order with `position`/`limit` in and `total` out (#3134).
     *
     * @param  array<string, mixed>  $args
     * @param  array{state: string, list: list<array<string, mixed>>}  $read
     * @return array<string, mixed>
     */
    private function computedQuery(string $username, array $args, array $read): array
    {
        $this->queryFilter($args, []);
        $this->rejectQuerySort($args);
        [$position, $limit] = $this->queryWindowArguments($args);

        return [
            ...$this->queryResponse($username, $read['state'], array_column($read['list'], 'id'), $position, $limit),
            'canCalculateChanges' => true,
        ];
    }

    /**
     * @param  array<string, mixed>  $args
     * @param  array{state: string, list: list<array<string, mixed>>}  $read
     * @return array<string, mixed>
     */
    private function computedQueryChanges(string $type, string $username, array $args, array $read): array
    {
        $this->queryFilter($args, []);
        $this->rejectQuerySort($args);
        $since = $args['sinceQueryState'] ?? null;
        if (! is_string($since)) {
            throw new JmapMethodException('invalidArguments', 'sinceQueryState is required.');
        }

        return JmapSnapshotChanges::queryChanges($type, $username, $since, $read['state'], $read['list']);
    }

    /**
     * A refused write as a SetError: the REST status picks the type, the REST error
     * code goes along as `wgw:code`, and a rate limit says when to try again.
     *
     * @return array<string, mixed>
     */
    private static function setError(ApiHttpException $e): array
    {
        $status = $e->getStatusCode();
        $type = match (true) {
            $status === 404 => 'notFound',
            $status === 403 => 'forbidden',
            $status === 429 => 'rateLimit',
            $status === 413 => 'tooLarge',
            $status === 400, $status === 409, $status === 422 => 'invalidProperties',
            default => 'serverFail',
        };
        $error = ['type' => $type, 'description' => $e->getMessage()];
        if ($type === 'invalidProperties') {
            $error['properties'] = $e->invalidProperties();
        }
        if ($type === 'rateLimit') {
            $error['retryAfter'] = (int) ($e->getHeaders()['Retry-After'] ?? 60);
        }
        if ($e->errorCode() !== null) {
            $error['wgw:code'] = $e->errorCode();
        }

        return $error;
    }

    /**
     * A refused custom method (`/respond`, `/refresh`, `/test`) as a method error.
     */
    private static function methodError(ApiHttpException $e): JmapMethodException
    {
        $error = self::setError($e);
        $type = match ($error['type']) {
            'notFound', 'forbidden' => $error['type'],
            'rateLimit' => 'serverUnavailable',
            'invalidProperties', 'tooLarge' => 'invalidArguments',
            default => 'serverFail',
        };
        $extra = array_filter([
            'retryAfter' => $error['retryAfter'] ?? null,
            'code' => $error['wgw:code'] ?? null,
        ], static fn (mixed $value): bool => $value !== null);

        return new JmapMethodException($type, $e->getMessage(), $extra);
    }
}
