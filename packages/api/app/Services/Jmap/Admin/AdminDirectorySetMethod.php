<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Exceptions\ApiHttpException;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\JmapPatchObject;
use App\Services\Jmap\JmapSetErrors;
use App\Services\Jmap\Methods\Concerns\ValidatesSetArguments;

/**
 * `Foo/set` of an admin type (#3230). Each create, update and destroy calls the admin
 * service the REST routes called, with the same checks and the same side effects; a refusal
 * of the service (its \InvalidArgumentException, the REST 400) becomes a SetError with the
 * same message. The state moves by itself: it is a digest of the records.
 *
 * An update is a PatchObject on the record as `Foo/get` returns it, so
 * `"memberIds/alice": true` adds one member and `"memberIds/alice": null` removes one.
 * Properties the server sets are refused when the patch changes them.
 */
abstract class AdminDirectorySetMethod extends AdminDirectoryMethod
{
    use ValidatesSetArguments;

    /**
     * Creates one record; returns its id. Throws \InvalidArgumentException for a refusal.
     *
     * @param  array<string, mixed>  $object
     */
    abstract protected function create(string $admin, array $object): string;

    /**
     * Writes the properties that differ between `$before` and `$after`: the record and the
     * record with the patch applied (id sets are arrays here, not objects).
     * Throws \InvalidArgumentException for a refusal.
     *
     * @param  array<string, mixed>  $before
     * @param  array<string, mixed>  $after
     */
    abstract protected function update(string $admin, string $id, array $before, array $after): void;

    /** Destroys one record. Throws \InvalidArgumentException for a refusal. */
    abstract protected function destroy(string $admin, string $id): void;

    /**
     * Properties a client may not change in an update.
     *
     * @return list<string>
     */
    abstract protected function immutableProperties(): array;

    /** @var array<string, array<string, mixed>>|null records by id, read again after a write */
    private ?array $byId = null;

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
        $this->byId = null;

        $created = [];
        $notCreated = [];
        foreach ($create as $creationId => $object) {
            $creationId = (string) $creationId;
            if (! is_array($object) || ($object !== [] && array_is_list($object))) {
                $notCreated[$creationId] = $this->invalid('A create must be an object.', []);

                continue;
            }
            try {
                $id = $this->create($username, $object);
                $this->byId = null;
                $created[$creationId] = $this->wire($this->record($id) ?? ['id' => $id]);
            } catch (\Throwable $e) {
                $this->byId = null;
                $notCreated[$creationId] = $this->setError($e, array_keys($object));
            }
        }

        $updated = [];
        $notUpdated = [];
        foreach ($update as $id => $patch) {
            $id = (string) $id;
            $before = $this->record($id);
            if ($before === null) {
                $notUpdated[$id] = ['type' => 'notFound', 'description' => $this->type->name().' not found.'];

                continue;
            }
            if (! is_array($patch) || ($patch !== [] && array_is_list($patch))) {
                $notUpdated[$id] = $this->invalid('An update must be a PatchObject.', []);

                continue;
            }
            try {
                $after = JmapPatchObject::apply($before, $patch);
                $changed = $this->changedImmutables($before, $after);
                if ($changed !== []) {
                    $notUpdated[$id] = $this->invalid('These properties cannot be changed: '.implode(', ', $changed).'.', $changed);

                    continue;
                }
                $this->update($username, $id, $before, $after);
                $this->byId = null;
                $updated[$id] = null;
            } catch (\Throwable $e) {
                $this->byId = null;
                $notUpdated[$id] = $this->setError($e, $this->topLevel(array_keys($patch)));
            }
        }

        $destroyed = [];
        $notDestroyed = [];
        foreach ($destroy as $id) {
            if ($this->record($id) === null) {
                $notDestroyed[$id] = ['type' => 'notFound', 'description' => $this->type->name().' not found.'];

                continue;
            }
            try {
                $this->destroy($username, $id);
                $destroyed[] = $id;
            } catch (\Throwable $e) {
                $notDestroyed[$id] = $e instanceof \InvalidArgumentException
                    ? ['type' => 'forbidden', 'description' => $e->getMessage()]
                    : $this->setError($e, []);
            }
            $this->byId = null;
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
     * A string property of a create or patched object, trimmed; `$default` when absent or null.
     *
     * @param  array<string, mixed>  $object
     */
    protected function stringProperty(array $object, string $property, ?string $default = ''): ?string
    {
        $value = $object[$property] ?? null;
        if ($value === null) {
            return $default;
        }
        if (! is_string($value) || strlen($value) > 4096) {
            throw new \InvalidArgumentException($property.' must be a string.');
        }

        return trim($value);
    }

    /**
     * The ids of an id-set property (`{ id: true }`), lowercased.
     *
     * @param  array<string, mixed>  $object
     * @return list<string>
     */
    protected function idSet(array $object, string $property): array
    {
        $value = $object[$property] ?? [];
        if ($value instanceof \stdClass) {
            $value = (array) $value;
        }
        if (! is_array($value) || ($value !== [] && array_is_list($value))) {
            throw new \InvalidArgumentException($property.' must be an object of ids to true.');
        }
        $ids = [];
        foreach ($value as $id => $on) {
            if ($on !== true) {
                throw new \InvalidArgumentException($property.' must be an object of ids to true.');
            }
            $ids[] = strtolower((string) $id);
        }
        sort($ids, SORT_STRING);

        return $ids;
    }

    /**
     * @return array<string, mixed>|null
     */
    private function record(string $id): ?array
    {
        if ($this->byId === null) {
            $this->byId = [];
            foreach ($this->type->records() as $record) {
                $this->byId[(string) $record['id']] = $record;
            }
        }

        return $this->byId[$id] ?? null;
    }

    /**
     * @param  array<string, mixed>  $before
     * @param  array<string, mixed>  $after
     * @return list<string>
     */
    private function changedImmutables(array $before, array $after): array
    {
        $changed = [];
        foreach ($this->immutableProperties() as $property) {
            if (json_encode($before[$property] ?? null) !== json_encode($after[$property] ?? null)) {
                $changed[] = $property;
            }
        }

        return $changed;
    }

    /**
     * @param  list<string>  $properties
     * @return array<string, mixed>
     */
    private function setError(\Throwable $e, array $properties): array
    {
        if ($e instanceof \InvalidArgumentException) {
            return str_ends_with($e->getMessage(), 'not found.')
                ? ['type' => 'notFound', 'description' => $e->getMessage()]
                : $this->invalid($e->getMessage(), $properties);
        }
        if ($e instanceof ApiHttpException) {
            return JmapSetErrors::fromApiException($e);
        }

        return JmapSetErrors::serverFail($e);
    }

    /**
     * @param  list<string>  $properties
     * @return array<string, mixed>
     */
    private function invalid(string $description, array $properties): array
    {
        return ['type' => 'invalidProperties', 'description' => $description, 'properties' => $properties];
    }

    /**
     * Top-level property names of patch keys (`memberIds/alice` → `memberIds`).
     *
     * @param  list<int|string>  $keys
     * @return list<string>
     */
    private function topLevel(array $keys): array
    {
        return array_values(array_unique(array_map(
            static fn (int|string $key): string => explode('/', (string) $key)[0],
            $keys,
        )));
    }
}
