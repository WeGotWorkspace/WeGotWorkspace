<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods\Concerns;

use App\Exceptions\ApiHttpException;
use App\Services\Jmap\JmapSetErrors;
use App\Services\Jmap\Methods\ProjectSetErrors;

/**
 * The per-item mechanics of Project/set and ProjectCollaborator/set (#3226): each create,
 * update or destroy runs on its own, a refusal lands in its not* bucket with the REST code as
 * `wgw:reason`, and an entry may name only the properties a client sets.
 */
trait ProjectSetItems
{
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
