<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods\Concerns;

use App\Exceptions\ApiHttpException;
use App\Services\Jmap\JmapSetErrors;
use App\Services\Jmap\Methods\ProjectSetErrors;
use App\Services\Projects\ProjectJmapState;

/**
 * The per-item mechanics of Project/set and ProjectCollaborator/set (#3226): each create,
 * update or destroy runs on its own, a refusal lands in its not* bucket with the REST code as
 * `wgw:reason`, and an entry may name only the properties a client sets.
 */
trait ProjectSetItems
{
    use ValidatesSetArguments;

    /**
     * The state before any item ran, after the `ifInState` guard, and the create, update and
     * destroy entries of the call.
     *
     * @param  array<string, mixed>  $args
     * @return array{0: string, 1: array<array-key, mixed>, 2: array<array-key, mixed>, 3: list<mixed>}
     */
    private function openSet(ProjectJmapState $states, string $username, array $args): array
    {
        $oldState = $states->stateFor($username);
        $this->guardIfInState($args, $oldState);

        return [$oldState, ...$this->setOperations($args)];
    }

    /**
     * Runs one item; a refusal lands in its not* bucket and leaves the other items alone.
     *
     * @param  array<string, array<string, mixed>>  $refusals
     */
    private function apply(array &$refusals, string $id, \Closure $item): void
    {
        try {
            $item();
        } catch (ApiHttpException $e) {
            $refusals[$id] = ProjectSetErrors::from($e);
        } catch (\Throwable $e) {
            $refusals[$id] = JmapSetErrors::serverFail($e);
        }
    }

    /**
     * Runs `$item` for each create or update entry, keyed by its creation id or object id.
     *
     * @param  array<array-key, mixed>  $entries
     * @param  \Closure(string, mixed): array<string, mixed>  $item  the entry's id and value; answers the stored object
     * @return array{0: array<string, array<string, mixed>>, 1: array<string, array<string, mixed>>} done, refused
     */
    private function eachEntry(array $entries, \Closure $item): array
    {
        $done = [];
        $refused = [];
        foreach ($entries as $id => $value) {
            $this->apply($refused, (string) $id, function () use ($item, $id, $value, &$done): void {
                $done[(string) $id] = $item((string) $id, $value);
            });
        }

        return [$done, $refused];
    }

    /**
     * Runs `$item` for each id to destroy; ids that are not non-empty strings are skipped.
     *
     * @param  list<mixed>  $ids
     * @param  \Closure(string): void  $item
     * @return array{0: list<string>, 1: array<string, array<string, mixed>>} destroyed, refused
     */
    private function eachDestroy(array $ids, \Closure $item): array
    {
        $destroyed = [];
        $refused = [];
        foreach ($ids as $id) {
            if (! is_string($id) || $id === '') {
                continue;
            }
            $this->apply($refused, $id, function () use ($item, $id, &$destroyed): void {
                $item($id);
                $destroyed[] = $id;
            });
        }

        return [$destroyed, $refused];
    }

    /**
     * A create or update entry: an object naming only properties the client may set.
     *
     * @param  list<string>  $allowed
     * @return array<string, mixed>
     */
    private function object(mixed $value, array $allowed): array
    {
        if (! is_array($value) || ($value !== [] && array_is_list($value))) {
            throw new ApiHttpException(400, 'The entry must be an object.', 'invalidProperties');
        }
        $refused = array_values(array_diff(array_map(strval(...), array_keys($value)), $allowed));
        if ($refused !== []) {
            throw new ApiHttpException(400, 'These properties are set by the server: '.implode(', ', $refused).'.', 'invalidProperties', $refused);
        }

        return $value;
    }

    /**
     * The /set response; the new state is read after every item ran.
     *
     * @param  array<string, array<string, array<string, mixed>>>  $done  created, updated
     * @param  list<string>  $destroyed
     * @param  array<string, array<string, array<string, mixed>>>  $refused  notCreated, notUpdated, notDestroyed
     * @return array<string, mixed>
     */
    private function setResponse(string $username, string $oldState, string $newState, array $done, array $destroyed, array $refused): array
    {
        return [
            'accountId' => $username,
            'oldState' => $oldState,
            'newState' => $newState,
            'created' => (object) ($done['created'] ?? []),
            'updated' => (object) ($done['updated'] ?? []),
            'destroyed' => $destroyed,
            'notCreated' => (object) ($refused['notCreated'] ?? []),
            'notUpdated' => (object) ($refused['notUpdated'] ?? []),
            'notDestroyed' => (object) ($refused['notDestroyed'] ?? []),
        ];
    }
}
