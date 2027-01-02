<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Admin\AdminConstants;
use App\Services\Admin\AdminUserProvisionerService;
use App\Services\Auth\Mfa\UserMfaService;
use App\Services\Jmap\Admin\AdminDirectorySetMethod;
use App\Services\Jmap\Admin\AdminDirectoryStates;
use App\Services\Jmap\Admin\AdminJmapGate;
use App\Services\Jmap\Admin\AdminUserType;

/**
 * AdminUser/set (#3230), in place of `POST/PATCH/DELETE admin/users` and
 * `POST admin/users/{username}/mfa-resets`, through the same {@see AdminUserProvisionerService}.
 *
 * - create: `username`, `password` (at least 10 characters), `displayName`, `email`,
 *   `teamIds`, `isAdmin`.
 * - update: `displayName`, `email`, `password` (write-only, never returned), `teamIds`,
 *   `enabled`, `isAdmin`; `mfaEnabled: false` resets the user's two-factor sign-in (a lost
 *   phone), and is a no-op when it is already off. Turning it on is the user's own step.
 * - destroy: deletes the account and everything it owns.
 */
final class AdminUserSetMethod extends AdminDirectorySetMethod
{
    private const CREATE_PROPERTIES = ['username', 'password', 'displayName', 'email', 'teamIds', 'isAdmin'];

    private const UPDATE_PROPERTIES = ['displayName', 'email', 'password', 'teamIds', 'enabled', 'isAdmin', 'mfaEnabled'];

    public function __construct(
        AdminUserType $type,
        AdminDirectoryStates $states,
        AdminJmapGate $gate,
        private readonly AdminUserProvisionerService $users,
        private readonly UserMfaService $mfa,
    ) {
        parent::__construct($type, $states, $gate);
    }

    public static function name(): string
    {
        return 'AdminUser/set';
    }

    protected function immutableProperties(): array
    {
        return ['id', 'username', 'createdAt'];
    }

    protected function create(string $admin, array $object): string
    {
        $this->refuseUnknown(array_keys($object), self::CREATE_PROPERTIES);
        $username = (string) $this->stringProperty($object, 'username');
        // As the REST route did: the name as sent, not lowercased first ("INVALID" is refused).
        if (preg_match('/^[a-z0-9][a-z0-9_-]{1,62}$/', $username) !== 1) {
            throw new \InvalidArgumentException('Username must be 2–63 characters: lowercase letters, digits, underscore, or hyphen.');
        }
        $password = $object['password'] ?? null;
        if (! is_string($password) || $password === '') {
            throw new \InvalidArgumentException('Use a password of at least 10 characters.');
        }
        $email = $this->stringProperty($object, 'email', null);
        $this->users->create(
            $username,
            $this->password($password),
            $this->limited((string) $this->stringProperty($object, 'displayName'), 'displayName'),
            $email === null ? null : $this->limited($email, 'email'),
            $this->groupUris($this->idSet($object, 'teamIds')),
            $this->boolProperty($object, 'isAdmin') ?? false,
        );

        return $username;
    }

    protected function update(string $admin, string $id, array $before, array $after): void
    {
        $this->refuseUnknown(
            array_values(array_diff(array_keys($after), array_keys($before))),
            self::UPDATE_PROPERTIES,
        );
        $input = [];
        foreach (['displayName', 'email'] as $property) {
            if (($after[$property] ?? null) !== ($before[$property] ?? null)) {
                $input[$property] = $this->limited((string) $this->stringProperty($after, $property), $property);
            }
        }
        if (array_key_exists('password', $after) && $after['password'] !== null) {
            if (! is_string($after['password'])) {
                throw new \InvalidArgumentException('password must be a string.');
            }
            $input['password'] = $this->password($after['password']);
        }
        $teams = $this->idSet($after, 'teamIds');
        if ($teams !== array_map('strval', array_keys($before['teamIds']))) {
            $input['groups'] = $this->groupUris($teams);
        }
        foreach (['enabled', 'isAdmin'] as $property) {
            $value = $this->boolProperty($after, $property);
            if ($value !== null && $value !== $before[$property]) {
                $input[$property] = $value;
            }
        }
        $mfa = $this->boolProperty($after, 'mfaEnabled');
        if ($mfa === true && $before['mfaEnabled'] !== true) {
            throw new \InvalidArgumentException('Only the user can turn on two-factor sign-in.');
        }

        if ($input !== []) {
            /** @var array{displayName?: string, email?: string, password?: string, groups?: list<string>, enabled?: bool, isAdmin?: bool} $input */
            $this->users->update($id, $input, $admin);
        }
        if ($mfa === false && $before['mfaEnabled'] === true) {
            $this->mfa->reset($id);
        }
    }

    protected function destroy(string $admin, string $id): void
    {
        $this->users->delete($id);
    }

    /**
     * @param  list<int|string>  $keys
     * @param  list<string>  $allowed
     */
    private function refuseUnknown(array $keys, array $allowed): void
    {
        $unknown = array_values(array_diff(array_map(strval(...), $keys), $allowed));
        if ($unknown !== []) {
            throw new \InvalidArgumentException('These properties cannot be set: '.implode(', ', $unknown).'.');
        }
    }

    /**
     * @param  array<string, mixed>  $object
     */
    private function boolProperty(array $object, string $property): ?bool
    {
        $value = $object[$property] ?? null;
        if ($value !== null && ! is_bool($value)) {
            throw new \InvalidArgumentException($property.' must be true or false.');
        }

        return $value;
    }

    private function password(string $password): string
    {
        if (strlen($password) < 10 || strlen($password) > 4096) {
            throw new \InvalidArgumentException('Use a password of at least 10 characters.');
        }

        return $password;
    }

    private function limited(string $value, string $property): string
    {
        if (mb_strlen($value) > 255) {
            throw new \InvalidArgumentException($property.' is longer than 255 characters.');
        }

        return $value;
    }

    /**
     * @param  list<string>  $slugs
     * @return list<string>
     */
    private function groupUris(array $slugs): array
    {
        return array_map(static fn (string $slug): string => AdminConstants::GROUP_PREFIX.$slug, $slugs);
    }
}
