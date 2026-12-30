<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Admin\AdminGroupManagementService;
use App\Services\Jmap\Admin\AdminDirectorySetMethod;
use App\Services\Jmap\Admin\AdminDirectoryStates;
use App\Services\Jmap\Admin\AdminJmapGate;
use App\Services\Jmap\Admin\AdminTeamType;

/**
 * AdminTeam/set (#3230), in place of `POST/PATCH/DELETE admin/groups` and
 * `PUT/DELETE admin/groups/{slug}/members/{username}`, through the same
 * {@see AdminGroupManagementService}.
 *
 * - create: `name` (the slug; from `displayName` when left out), `displayName`, `memberIds`.
 * - update: `displayName`, `memberIds` (`"memberIds/alice": true` adds one member,
 *   `"memberIds/alice": null` removes one). Team admins are appointed by a Team admin,
 *   not here.
 * - destroy: deletes the Team with its Projects, collections and folder.
 */
final class AdminTeamSetMethod extends AdminDirectorySetMethod
{
    private const CREATE_PROPERTIES = ['name', 'displayName', 'memberIds'];

    public function __construct(
        AdminTeamType $type,
        AdminDirectoryStates $states,
        AdminJmapGate $gate,
        private readonly AdminGroupManagementService $teams,
    ) {
        parent::__construct($type, $states, $gate);
    }

    public static function name(): string
    {
        return 'AdminTeam/set';
    }

    protected function immutableProperties(): array
    {
        return ['id', 'name', 'teamAdminIds', 'projectCount'];
    }

    protected function create(string $admin, array $object): string
    {
        $unknown = array_values(array_diff(array_map(strval(...), array_keys($object)), self::CREATE_PROPERTIES));
        if ($unknown !== []) {
            throw new \InvalidArgumentException('These properties cannot be set: '.implode(', ', $unknown).'.');
        }
        $displayName = $this->displayName($object);
        $raw = (string) $this->stringProperty($object, 'name');
        if ($raw === '') {
            $raw = $displayName;
        }
        if ($raw === '') {
            throw new \InvalidArgumentException('Team name is required.');
        }
        $slug = $this->teams->normalizeSlug($raw);
        $members = $this->members($object);
        $this->teams->create($slug, $displayName);
        if ($members !== []) {
            $this->teams->update($slug, null, $members);
        }

        return $slug;
    }

    protected function update(string $admin, string $id, array $before, array $after): void
    {
        $unknown = array_values(array_diff(array_keys($after), array_keys($before)));
        if ($unknown !== []) {
            throw new \InvalidArgumentException('These properties cannot be set: '.implode(', ', $unknown).'.');
        }
        $displayName = ($after['displayName'] ?? null) !== $before['displayName'] ? $this->displayName($after) : null;
        $members = $this->members($after);
        $this->teams->update(
            $id,
            $displayName,
            $members !== array_map('strval', array_keys($before['memberIds'])) ? $members : null,
        );
    }

    protected function destroy(string $admin, string $id): void
    {
        $this->teams->delete($id);
    }

    /**
     * @param  array<string, mixed>  $object
     */
    private function displayName(array $object): string
    {
        $name = (string) $this->stringProperty($object, 'displayName');
        if (mb_strlen($name) > 255) {
            throw new \InvalidArgumentException('displayName is longer than 255 characters.');
        }

        return $name;
    }

    /**
     * @param  array<string, mixed>  $object
     * @return list<string>
     */
    private function members(array $object): array
    {
        $members = $this->idSet($object, 'memberIds');
        foreach ($members as $username) {
            if (preg_match('/^[a-z0-9][a-z0-9_-]{1,62}$/', $username) !== 1) {
                throw new \InvalidArgumentException('Invalid team or username.');
            }
        }

        return $members;
    }
}
