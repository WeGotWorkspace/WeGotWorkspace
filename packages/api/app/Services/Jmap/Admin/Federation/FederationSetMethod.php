<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Exceptions\ApiHttpException;
use App\Services\Jmap\Admin\AdminDirectoryMethod;
use App\Services\Jmap\Admin\AdminDirectorySetMethod;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\ValidatesSetArguments;

/**
 * `Foo/set` of a federation type (#3232). Each write goes through the service the REST route
 * used, so its checks are the same; a refusal becomes a SetError ({@see FederationSetErrors})
 * that keeps the old API `code`. The state is read again afterwards, so every write moves it.
 *
 * Unlike {@see AdminDirectorySetMethod}, a create or update answers the properties the server
 * set, such as an invitation link or a client secret that is shown this once. A type
 * overrides what it offers; the rest is refused with `forbidden`.
 */
abstract class FederationSetMethod extends AdminDirectoryMethod
{
    use ValidatesSetArguments;

    /**
     * Creates one record; its created properties, with `id`.
     *
     * @param  array<string, mixed>  $object
     * @return array<string, mixed>
     *
     * @throws ApiHttpException
     */
    protected function create(string $username, array $object): array
    {
        throw new ApiHttpException(403, $this->type->name().' cannot be created.', 'forbidden');
    }

    /**
     * Applies one patch; the properties the server changed beyond the patch, or an empty array.
     *
     * @param  array<string, mixed>  $patch
     * @return array<string, mixed>
     *
     * @throws ApiHttpException
     */
    protected function update(string $username, string $id, array $patch): array
    {
        throw new ApiHttpException(403, $this->type->name().' cannot be changed.', 'forbidden');
    }

    /**
     * @throws ApiHttpException
     */
    protected function destroy(string $username, string $id): void
    {
        throw new ApiHttpException(403, $this->type->name().' cannot be destroyed.', 'forbidden');
    }

    protected function handleAsAdmin(string $username, array $args): array
    {
        $oldState = $this->states->handOut($this->type, $this->type->records());
        $this->guardIfInState($args, $oldState);
        [$create, $update, $destroy] = $this->setOperations($args);
        foreach ($destroy as $id) {
            if (! is_string($id) || $id === '') {
                throw new JmapMethodException('invalidArguments', 'destroy is a list of ids.');
            }
        }

        $created = [];
        $notCreated = [];
        foreach ($create as $creationId => $object) {
            try {
                $created[(string) $creationId] = $this->create($username, self::object($object));
            } catch (ApiHttpException $e) {
                $notCreated[(string) $creationId] = FederationSetErrors::from($e);
            }
        }

        $updated = [];
        $notUpdated = [];
        foreach ($update as $id => $patch) {
            try {
                $changed = $this->update($username, (string) $id, self::object($patch));
                $updated[(string) $id] = $changed === [] ? null : $changed;
            } catch (ApiHttpException $e) {
                $notUpdated[(string) $id] = FederationSetErrors::from($e);
            }
        }

        $destroyed = [];
        $notDestroyed = [];
        foreach ($destroy as $id) {
            try {
                $this->destroy($username, $id);
                $destroyed[] = $id;
            } catch (ApiHttpException $e) {
                $notDestroyed[$id] = FederationSetErrors::from($e);
            }
        }

        return [
            'accountId' => $username,
            'oldState' => $oldState,
            'newState' => $this->states->handOut($this->type, $this->type->records()),
            'created' => (object) $created,
            'updated' => (object) $updated,
            'destroyed' => $destroyed,
            'notCreated' => (object) $notCreated,
            'notUpdated' => (object) $notUpdated,
            'notDestroyed' => (object) $notDestroyed,
        ];
    }

    /**
     * Refuses any property of `$object` outside `$allowed`, naming them.
     *
     * @param  array<string, mixed>  $object
     * @param  list<string>  $allowed
     *
     * @throws ApiHttpException
     */
    protected static function onlyProperties(array $object, array $allowed): void
    {
        $other = array_values(array_diff(array_map(strval(...), array_keys($object)), $allowed));
        if ($other !== []) {
            throw new ApiHttpException(400, 'These properties cannot be set here: '.implode(', ', $other).'.', 'invalidProperties', $other);
        }
    }

    /** A numeric record id, or notFound (ids are never probed). */
    protected static function numericId(string $id, string $what): int
    {
        if (preg_match('/^[1-9][0-9]{0,18}$/', $id) !== 1) {
            throw new ApiHttpException(404, $what.' not found.', 'not_found');
        }

        return (int) $id;
    }

    /**
     * @return array<string, mixed>
     *
     * @throws ApiHttpException
     */
    private static function object(mixed $value): array
    {
        if (! is_array($value) || ($value !== [] && array_is_list($value))) {
            throw new ApiHttpException(400, 'Each create and update is an object.', 'invalidProperties');
        }

        return $value;
    }
}
