<?php

declare(strict_types=1);

namespace App\Services\Jmap\Versions;

use App\Exceptions\ApiHttpException;
use App\Models\FileVersion;
use App\Services\Jmap\FileNodes\FileNodeAccountSupport;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\JmapRequestContext;
use App\Services\Versions\CheckpointRebase;
use App\Services\Versions\VersionMarkers;
use App\Services\Versions\VersionPresenter;

/**
 * What every `FileVersion` method shares (#3225, urn:wgw:jmap:versions):
 * the caller as a principal, the type's state, the wire record and the
 * mapping of the version services' HTTP errors to method errors.
 *
 * The state is a hash over the user's Drive roots with their version
 * markers ({@see VersionMarkers}) and the user's member grants, so a write
 * moves it for everyone who can see that root and a grant change moves it
 * too. It carries no name, path or count.
 *
 * Method errors keep the old REST answer as `status` and `code` (and
 * `headVersionId` on a rebase), so a client decides retry or give up as it
 * did: 400/422 `invalidArguments`, 404 `notFound`, 409 `conflict`, 413
 * `tooLarge`, 429 `rateLimit` (with `retryAfter` seconds), 503
 * `serverUnavailable`, anything else `serverFail`.
 */
final class FileVersionJmap
{
    private const STATE_PREFIX = 'fv1-';

    public function __construct(
        private readonly FileNodeAccountSupport $accounts,
        private readonly VersionMarkers $markers,
        private readonly VersionPresenter $presenter,
        private readonly JmapRequestContext $context,
    ) {}

    /** @return array{username: string, role: string} */
    public function principal(string $username): array
    {
        return $this->accounts->principalFor($username);
    }

    public function state(string $username): string
    {
        return $this->context->remember('fileversion.state.'.$username, function () use ($username): string {
            ['roots' => $roots, 'grantPairs' => $grantPairs] = $this->accounts->rootsAndGrantPairs($username);

            return self::stateFrom($this->markers->markersFor($roots), $grantPairs);
        });
    }

    /** @param  array<string, int>  $markers  root → version marker */
    public static function stateFrom(array $markers, string $grantPairs): string
    {
        ksort($markers, SORT_STRING);
        // Length-prefixed `root=marker` lines: unambiguous for any byte in a path.
        $basis = '';
        foreach ($markers as $root => $marker) {
            $basis .= strlen((string) $root).':'.$root.'='.$marker."\n";
        }

        return self::STATE_PREFIX.substr(hash('sha256', $basis."grants\n".$grantPairs), 0, 32);
    }

    /**
     * @param  list<FileVersion>  $versions
     * @return list<array<string, mixed>>
     */
    public function records(array $versions): array
    {
        $shapes = $this->presenter->many($versions);
        $out = [];
        foreach ($versions as $i => $version) {
            $shape = $shapes[$i];
            // `versionId` stays next to `id` (the same value): the app's stored offline history uses it.
            $out[] = [
                'id' => (string) $version->version_id,
                'nodeId' => (string) $version->document_id,
                'blobId' => FileVersionBlobs::blobId($version),
                ...$shape,
            ];
        }

        return $out;
    }

    /** @return array<string, mixed> */
    public function record(FileVersion $version): array
    {
        return $this->records([$version])[0];
    }

    /**
     * Runs a version service call and turns its HTTP errors into method errors.
     *
     * @template T
     *
     * @param  callable(): T  $operation
     * @return T
     */
    public function run(callable $operation): mixed
    {
        try {
            return $this->markers->batch($operation);
        } catch (CheckpointRebase $e) {
            throw new JmapMethodException('conflict', $e->getMessage(), [
                'status' => 409,
                'code' => $e->reason,
                'headVersionId' => $e->headVersionId,
            ]);
        } catch (ApiHttpException $e) {
            throw self::methodError($e);
        } finally {
            // The write moved the markers: the state read before it is stale.
            $this->context->forget();
        }
    }

    public static function methodError(ApiHttpException $e): JmapMethodException
    {
        $status = $e->getStatusCode();
        $type = match (true) {
            $status === 400, $status === 422 => 'invalidArguments',
            $status === 404 => 'notFound',
            $status === 409 => 'conflict',
            $status === 413 => 'tooLarge',
            $status === 429 => 'rateLimit',
            $status === 503 => 'serverUnavailable',
            default => 'serverFail',
        };
        $extra = ['status' => $status, 'code' => $e->errorCode() ?? 'server_error'];
        if ($e->invalidProperties() !== []) {
            $extra['properties'] = $e->invalidProperties();
        }
        $retryAfter = $e->getHeaders()['Retry-After'] ?? null;
        if ($retryAfter !== null) {
            $extra['retryAfter'] = (int) $retryAfter;
        }

        return new JmapMethodException($type, $e->getMessage(), $extra);
    }

    /**
     * A version id argument.
     *
     * @param  array<string, mixed>  $args
     */
    public static function versionIdArg(array $args, string $key = 'id'): string
    {
        $id = $args[$key] ?? null;
        if (! is_string($id) || preg_match('/^[0-9A-HJKMNP-TV-Z]{26}$/', $id) !== 1) {
            throw new JmapMethodException('invalidArguments', $key.' must be a version id.', ['status' => 400, 'code' => 'bad_request']);
        }

        return $id;
    }

    public static function isNodeId(mixed $nodeId): bool
    {
        return is_string($nodeId) && preg_match('/^fn-[0-9a-f]{32}$/', $nodeId) === 1;
    }
}
