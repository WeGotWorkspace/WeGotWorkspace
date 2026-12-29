<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Services\Guest\ExternalUserGate;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ProjectSetItems;
use App\Services\Projects\ProjectJmapState;
use App\Services\Projects\ProjectLifecycle;
use App\Services\Projects\ProjectService;

/**
 * Project/set (#3226) over the same services the REST routes used, with the same checks: a member
 * of the Project's Team reads, a team admin of it writes, anyone else gets `notFound`, and an
 * invited guest is refused every write (`wgw.not-external` on the old routes).
 *
 * - create `{teamSlug, name, color?}`
 * - update `{name?, color?, archived?}`: `archived` archives or unarchives. An unarchive runs
 *   before a rename in the same patch, an archive after it, so the rename meets a live Project.
 * - destroy purges an archived Project for good (`wgw:reason` `not_archived` otherwise).
 *
 * `created` and `updated` carry the whole Project as stored, since every property but the name and
 * color is computed by the server.
 */
final class ProjectSetMethod implements JmapMethodInterface
{
    use ProjectSetItems;

    private const CREATE_PROPERTIES = ['teamSlug', 'name', 'color'];

    private const UPDATE_PROPERTIES = ['name', 'color', 'archived'];

    public function __construct(
        private readonly ProjectService $projects,
        private readonly ProjectLifecycle $lifecycle,
        private readonly ProjectJmapState $states,
        private readonly ExternalUserGate $external,
    ) {}

    public static function name(): string
    {
        return 'Project/set';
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
        [$oldState, $create, $update, $destroy] = $this->openSet($this->states, $username, $args);

        [$created, $notCreated] = $this->eachEntry($create, function (string $creationId, mixed $payload) use ($username): array {
            $this->external->assertNotExternal($username, 'Project changes');

            return $this->projects->create($username, $this->object($payload, self::CREATE_PROPERTIES));
        });
        [$updated, $notUpdated] = $this->eachEntry($update, fn (string $id, mixed $patch): array => $this->update($username, $id, $this->object($patch, self::UPDATE_PROPERTIES)));
        [$destroyed, $notDestroyed] = $this->eachDestroy($destroy, function (string $id) use ($username): void {
            $this->external->assertNotExternal($username, 'Project changes');
            $this->lifecycle->purge($username, $id);
        });

        return $this->setResponse(
            $username,
            $oldState,
            $this->states->stateFor($username),
            ['created' => $created, 'updated' => $updated],
            $destroyed,
            ['notCreated' => $notCreated, 'notUpdated' => $notUpdated, 'notDestroyed' => $notDestroyed],
        );
    }

    /**
     * @param  array<string, mixed>  $patch
     * @return array<string, mixed>
     */
    private function update(string $username, string $id, array $patch): array
    {
        $this->external->assertNotExternal($username, 'Project changes');
        if ($patch === []) {
            throw new ApiHttpException(400, 'Nothing to change: send name, color or archived.', 'invalidProperties', self::UPDATE_PROPERTIES);
        }
        $archived = $patch['archived'] ?? null;
        if (array_key_exists('archived', $patch) && ! is_bool($archived)) {
            throw new ApiHttpException(400, 'archived must be true or false.', 'invalidProperties', ['archived']);
        }
        unset($patch['archived']);

        $project = null;
        if ($archived === false) {
            $project = $this->lifecycle->unarchive($username, $id);
        }
        if ($patch !== []) {
            $project = $this->projects->patch($username, $id, $patch);
        }
        if ($archived === true) {
            $project = $this->lifecycle->archive($username, $id);
        }

        return $project ?? $this->projects->show($username, $id);
    }
}
