<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Http\RateLimiting\VersionRateLimiters;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\JmapSetErrors;
use App\Services\Jmap\Methods\Concerns\ValidatesSetArguments;
use App\Services\Jmap\Versions\FileVersionJmap;
use App\Services\Versions\CheckpointBatch;
use App\Services\Versions\VersionAccess;
use App\Services\Versions\VersionHistory;

/**
 * FileVersion/set (#3225), the history panel's "Name version" and rename:
 *
 * - create `{nodeId, name}` seals the file's open head under `name` (or names
 *   the newest version when no head is open) and returns the whole record;
 * - update `{name}` renames a version, `null` clears the name;
 * - destroy is `forbidden`: versions go only by thinning.
 *
 * Each create and each update counts once toward the per-principal
 * `versions` minute ({@see VersionRateLimiters}); an entry that finds the
 * minute full is a `rateLimit` SetError and the entries before it still
 * apply. Every check stays in the
 * services: edit access and no guest ({@see VersionAccess}), else `notFound`.
 * A SetError carries the old REST `status` and `code`.
 */
final class FileVersionSetMethod implements JmapMethodInterface
{
    use ValidatesSetArguments;

    public function __construct(
        private readonly FileVersionJmap $versions,
        private readonly VersionAccess $access,
        private readonly VersionHistory $history,
    ) {}

    public static function name(): string
    {
        return 'FileVersion/set';
    }

    public static function capability(): string
    {
        return JmapCapabilities::VERSIONS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $oldState = $this->versions->state($username);
        $this->guardIfInState($args, $oldState);
        [$create, $update, $destroy] = $this->setOperations($args);
        $principal = $this->versions->principal($username);

        $created = [];
        $notCreated = [];
        foreach ($create as $creationId => $payload) {
            try {
                $created[(string) $creationId] = $this->versions->run(function () use ($payload, $principal, $username): array {
                    VersionRateLimiters::hit(VersionRateLimiters::VERSIONS, $username);
                    $payload = self::object($payload, ['nodeId', 'name']);
                    $name = CheckpointBatch::name($payload['name'] ?? null);
                    if ($name === null) {
                        throw new ApiHttpException(400, 'name is required.', 'bad_request', ['name']);
                    }
                    $nodeId = $payload['nodeId'] ?? null;
                    if (! FileVersionJmap::isNodeId($nodeId)) {
                        throw new ApiHttpException(400, 'nodeId is malformed.', 'bad_request', ['nodeId']);
                    }

                    /** @var string $nodeId */
                    return $this->versions->record($this->history->name($this->access->nodeFor($nodeId, $principal), $name));
                });
            } catch (JmapMethodException $e) {
                $notCreated[(string) $creationId] = self::setError($e);
            } catch (\Throwable $e) {
                $notCreated[(string) $creationId] = JmapSetErrors::serverFail($e);
            }
        }

        $updated = [];
        $notUpdated = [];
        foreach ($update as $id => $patch) {
            try {
                $this->versions->run(function () use ($id, $patch, $principal, $username): void {
                    VersionRateLimiters::hit(VersionRateLimiters::VERSIONS, $username);
                    $patch = self::object($patch, ['name']);
                    if (! array_key_exists('name', $patch)) {
                        throw new ApiHttpException(400, 'name is required.', 'bad_request', ['name']);
                    }
                    $name = CheckpointBatch::name($patch['name']);
                    [$version] = $this->access->versionFor(FileVersionJmap::versionIdArg(['id' => (string) $id]), $principal);
                    $this->history->rename($version, $name);
                });
                $updated[(string) $id] = null;
            } catch (JmapMethodException $e) {
                $notUpdated[(string) $id] = self::setError($e);
            } catch (\Throwable $e) {
                $notUpdated[(string) $id] = JmapSetErrors::serverFail($e);
            }
        }

        $notDestroyed = [];
        foreach ($destroy as $id) {
            if (is_string($id) && $id !== '') {
                $notDestroyed[$id] = ['type' => 'forbidden', 'description' => 'Versions cannot be deleted.'];
            }
        }

        return [
            'accountId' => $username,
            'oldState' => $oldState,
            'newState' => $this->versions->state($username),
            'created' => $created,
            'updated' => $updated,
            'destroyed' => [],
            'notCreated' => $notCreated,
            'notUpdated' => $notUpdated,
            'notDestroyed' => $notDestroyed,
        ];
    }

    /**
     * @param  list<string>  $allowed
     * @return array<string, mixed>
     */
    private static function object(mixed $value, array $allowed): array
    {
        if (! is_array($value) || ($value !== [] && array_is_list($value))) {
            throw new ApiHttpException(400, 'The entry must be an object.', 'bad_request');
        }
        $unknown = array_values(array_diff(array_map(strval(...), array_keys($value)), $allowed));
        if ($unknown !== []) {
            throw new ApiHttpException(400, 'Only '.implode(', ', $allowed).' can be set.', 'bad_request', $unknown);
        }

        return $value;
    }

    /** @return array<string, mixed> */
    private static function setError(JmapMethodException $e): array
    {
        $error = $e->errorArgs();
        if ($error['type'] === 'invalidArguments') {
            $error['type'] = 'invalidProperties';
            $error['properties'] ??= [];
        }

        return $error;
    }
}
