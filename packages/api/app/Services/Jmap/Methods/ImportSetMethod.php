<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Import\ImportJobService;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;

/**
 * Import/set (urn:wgw:jmap:import, #2388): creates the principal's import job
 * from an uploaded blob, or destroys it.
 *
 * `create` takes { kind, blobId, targetId }. It checks write access to the
 * target collection, scans the blob once into item byte ranges, and answers
 * the job, or a SetError: invalidProperties, forbidden, targetNotFound,
 * blobNotFound, noImportableItems, tooLarge. A file with no importable items
 * creates no job. There is one job per principal: a new job replaces the
 * previous one. `update` is not supported (notUpdated forbidden).
 */
final class ImportSetMethod implements JmapMethodInterface
{
    public function __construct(private readonly ImportJobService $jobs) {}

    public static function name(): string
    {
        return 'Import/set';
    }

    public static function capability(): string
    {
        return JmapCapabilities::IMPORT;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $create = $args['create'] ?? [];
        $update = $args['update'] ?? [];
        $destroy = $args['destroy'] ?? [];
        if (! is_array($create) || ! is_array($update) || ! is_array($destroy) || ! array_is_list($destroy)) {
            throw new JmapMethodException('invalidArguments', 'create and update must be objects, destroy a list of ids.');
        }
        if (count($create) > 1) {
            throw new JmapMethodException('invalidArguments', 'An account has one import job: create at most one.');
        }

        $created = [];
        $notCreated = [];
        foreach ($create as $creationId => $properties) {
            $result = is_array($properties)
                ? $this->jobs->create($username, $properties['kind'] ?? null, $properties['blobId'] ?? null, $properties['targetId'] ?? null)
                : ['type' => 'invalidProperties', 'description' => 'The job must be an object.'];
            if (isset($result['type'])) {
                $notCreated[(string) $creationId] = $result;
            } else {
                $created[(string) $creationId] = $result;
            }
        }

        $notUpdated = [];
        foreach (array_keys($update) as $id) {
            $notUpdated[(string) $id] = ['type' => 'forbidden', 'description' => 'An import job cannot be updated.'];
        }

        $destroyed = [];
        $notDestroyed = [];
        foreach ($destroy as $id) {
            if (is_string($id) && $this->jobs->destroy($username, $id)) {
                $destroyed[] = $id;
            } else {
                $notDestroyed[is_string($id) ? $id : ''] = ['type' => 'notFound'];
            }
        }

        $state = $this->jobs->current($username);

        return [
            'accountId' => $username,
            'oldState' => null,
            'newState' => $state === null ? 'none' : $state['id'],
            'created' => $created === [] ? new \stdClass : $created,
            'updated' => new \stdClass,
            'destroyed' => $destroyed,
            'notCreated' => $notCreated === [] ? new \stdClass : $notCreated,
            'notUpdated' => $notUpdated === [] ? new \stdClass : $notUpdated,
            'notDestroyed' => $notDestroyed === [] ? new \stdClass : $notDestroyed,
        ];
    }
}
