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
        $before = $this->states->handOut($this->type, $this->type->records());
        $this->guardIfInState($args, $before);
        [$create, $update, $destroy] = $this->setOperations($args);
        // Every destroy id is checked before anything is written.
        if (array_filter($destroy, static fn (mixed $id): bool => ! is_string($id) || $id === '') !== []) {
            throw new JmapMethodException('invalidArguments', 'destroy is a list of ids.');
        }

        /** @var array{created: array<string, mixed>, updated: array<string, mixed>, destroyed: array<string, mixed>} $done */
        $done = ['created' => [], 'updated' => [], 'destroyed' => []];
        /** @var array{created: array<string, mixed>, updated: array<string, mixed>, destroyed: array<string, mixed>} $refused */
        $refused = $done;
        foreach ($create as $creationId => $object) {
            $this->attempt($done, $refused, 'created', (string) $creationId,
                fn (): array => $this->create($username, self::object($object)));
        }
        foreach ($update as $id => $patch) {
            $this->attempt($done, $refused, 'updated', (string) $id,
                fn (): ?array => $this->update($username, (string) $id, self::object($patch)) ?: null);
        }
        foreach ($destroy as $id) {
            $this->attempt($done, $refused, 'destroyed', $id, function () use ($username, $id): bool {
                $this->destroy($username, $id);

                return true;
            });
        }

        return [
            'accountId' => $username,
            'oldState' => $before,
            'newState' => $this->states->handOut($this->type, $this->type->records()),
            'created' => (object) $done['created'],
            'updated' => (object) $done['updated'],
            'destroyed' => array_map(strval(...), array_keys($done['destroyed'])),
            'notCreated' => (object) $refused['created'],
            'notUpdated' => (object) $refused['updated'],
            'notDestroyed' => (object) $refused['destroyed'],
        ];
    }

    /**
     * Runs one write: its answer goes into `$done`, a refusal into `$refused` as a SetError.
     *
     * @param  array<string, array<string, mixed>>  $done
     * @param  array<string, array<string, mixed>>  $refused
     * @param  callable(): mixed  $write
     */
    private function attempt(array &$done, array &$refused, string $kind, string $id, callable $write): void
    {
        try {
            $done[$kind][$id] = $write();
        } catch (ApiHttpException $e) {
            $refused[$kind][$id] = FederationSetErrors::from($e);
        }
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
