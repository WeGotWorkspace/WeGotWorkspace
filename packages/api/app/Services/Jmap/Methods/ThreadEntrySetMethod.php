<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ValidatesSetArguments;
use App\Services\Threads\Jmap\ThreadEntryAccountState;
use App\Services\Threads\Jmap\ThreadEntryWriter;

/**
 * ThreadEntry/set (#3224): comment, reply, edit, react, resolve, archive and
 * delete on any subject ({@see ThreadEntryWriter}). `created` and `updated`
 * carry the whole entry as it is now. Thread refusals have their own SetError
 * types: `wgw:subjectMoved` (a stale `scopeId`), `wgw:alreadyStored` (the
 * creation id was stored under an earlier scope), `wgw:threadFull` and
 * `wgw:conflict` (a deleted or activity entry).
 */
final class ThreadEntrySetMethod implements JmapMethodInterface
{
    use ValidatesSetArguments;

    public function __construct(
        private readonly ThreadEntryWriter $writer,
        private readonly ThreadEntryAccountState $state,
    ) {}

    public static function name(): string
    {
        return 'ThreadEntry/set';
    }

    public static function capability(): string
    {
        return JmapCapabilities::THREADS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $oldState = $this->state->state($username);
        $this->guardIfInState($args, $oldState);
        [$create, $update, $destroy] = $this->setOperations($args);

        $result = ['created' => [], 'updated' => [], 'destroyed' => [], 'notCreated' => [], 'notUpdated' => [], 'notDestroyed' => []];
        foreach ($create as $creationId => $object) {
            [$entry, $error] = is_array($object)
                ? $this->writer->create($username, (string) $creationId, $object)
                : [null, self::notAnObject()];
            self::record($result, 'created', 'notCreated', (string) $creationId, $entry, $error);
        }
        foreach ($update as $id => $patch) {
            [$entry, $error] = is_array($patch)
                ? $this->writer->update($username, (string) $id, $patch)
                : [null, self::notAnObject()];
            self::record($result, 'updated', 'notUpdated', (string) $id, $entry, $error);
        }
        foreach ($destroy as $id) {
            $error = is_string($id) ? $this->writer->destroy($username, $id) : self::notAnObject();
            if ($error === null) {
                $result['destroyed'][] = (string) $id;
            } else {
                $result['notDestroyed'][is_string($id) ? $id : ''] = $error;
            }
        }

        // oldState was remembered for this batch; newState is read again, after the writes above.
        return ['accountId' => $username, 'oldState' => $oldState, 'newState' => $this->state->freshState($username)] + $result;
    }

    /**
     * @param  array<string, mixed>  $result
     * @param  array<string, mixed>|null  $entry
     * @param  array<string, mixed>|null  $error
     */
    private static function record(array &$result, string $ok, string $not, string $key, ?array $entry, ?array $error): void
    {
        if ($error === null) {
            $result[$ok][$key] = $entry;
        } else {
            $result[$not][$key] = $error;
        }
    }

    /** @return array<string, mixed> */
    private static function notAnObject(): array
    {
        return ['type' => 'invalidProperties', 'description' => 'Expected a ThreadEntry object.', 'properties' => []];
    }
}
