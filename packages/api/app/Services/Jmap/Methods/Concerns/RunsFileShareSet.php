<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods\Concerns;

use App\Exceptions\ApiHttpException;
use App\Http\RateLimiting\WgwApiRateLimiters;
use App\Services\Jmap\FileShares\FileShareState;
use App\Services\Jmap\JmapSetErrors;
use App\Services\Jmap\Methods\FileShareSetMethod;

/**
 * The shared /set loop of FileShare/set and FileShareInvite/set (#3223): ifInState against the
 * FileShare state, one entry at a time, the share SetError map, and the old and new state
 * remembered so FileShare/changes can answer from either.
 *
 * @property-read FileShareState $state
 */
trait RunsFileShareSet
{
    use AppliesChargedSetEntries;
    use ValidatesSetArguments;

    /**
     * @param  array<string, mixed>  $args
     * @param  callable(mixed): array<string, mixed>  $create  creation payload → created object
     * @param  callable(string, mixed): array<string, mixed>  $update  id and patch → updated object
     * @param  callable(string): void  $destroy
     * @return array<string, mixed>
     */
    private function runFileShareSet(string $username, array $args, callable $create, callable $update, callable $destroy): array
    {
        $old = $this->state->current($username);
        $this->guardIfInState($args, $old->state);
        [$creates, $updates, $destroys] = $this->setOperations($args);

        $created = [];
        $notCreated = [];
        foreach ($creates as $creationId => $payload) {
            $creationId = (string) $creationId;
            $this->attemptFileShareEntry($username, $creationId, function () use ($create, $payload, $creationId, &$created): void {
                $created[$creationId] = $create($payload);
            }, $notCreated);
        }

        $updated = [];
        $notUpdated = [];
        foreach ($updates as $id => $patch) {
            $id = (string) $id;
            $this->attemptFileShareEntry($username, $id, function () use ($update, $patch, $id, &$updated): void {
                $updated[$id] = $update($id, $patch);
            }, $notUpdated);
        }

        $destroyed = [];
        $notDestroyed = [];
        foreach ($destroys as $id) {
            if (! is_string($id) || $id === '') {
                continue;
            }
            $this->attemptFileShareEntry($username, $id, function () use ($destroy, $id, &$destroyed): void {
                $destroy($id);
                $destroyed[] = $id;
            }, $notDestroyed);
        }

        $new = $this->state->fresh($username);
        $this->state->remember($username, $old);
        $this->state->remember($username, $new);

        return [
            'accountId' => $username,
            'oldState' => $old->state,
            'newState' => $new->state,
            'created' => $created === [] ? null : $created,
            'updated' => $updated === [] ? null : $updated,
            'destroyed' => $destroyed === [] ? null : $destroyed,
            'notCreated' => $notCreated === [] ? null : $notCreated,
            'notUpdated' => $notUpdated === [] ? null : $notUpdated,
            'notDestroyed' => $notDestroyed === [] ? null : $notDestroyed,
        ];
    }

    /**
     * @param  array<string, array<string, mixed>>  $failures
     */
    private function attemptFileShareEntry(string $username, string $id, callable $entry, array &$failures): void
    {
        if ($this->nextChargedEntry() > 0 && ! WgwApiRateLimiters::consumeApiObject($username)) {
            $failures[$id] = ['type' => 'rateLimit', 'description' => 'Too many requests.'];

            return;
        }
        try {
            $entry();
        } catch (ApiHttpException $e) {
            $failures[$id] = FileShareSetMethod::setError($e);
        } catch (\Throwable $e) {
            $failures[$id] = JmapSetErrors::serverFail($e);
        }
    }
}
