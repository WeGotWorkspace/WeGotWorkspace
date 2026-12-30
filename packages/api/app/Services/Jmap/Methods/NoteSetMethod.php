<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapAccountStateCodec;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ReadsIfMatchArgument;
use App\Services\Jmap\Methods\Concerns\ValidatesSetArguments;
use App\Services\Notes\JmapNoteWriter;
use App\Services\Notes\NoteRepository;

/**
 * Note/set: create, update (fields, a move by `notebookId`, `starred`) and
 * destroy through {@see JmapNoteWriter}. The top-level ifInState is the
 * account state (RFC 8620 §5.3). The vendor argument `wgw:ifMatch`
 * (`{noteId: etag}`) guards each listed update or destroy on its own: a stale
 * etag refuses only that id with `wgw:etagMismatch`, and the others still apply.
 */
final class NoteSetMethod implements JmapMethodInterface
{
    use ReadsIfMatchArgument;
    use ValidatesSetArguments;

    public function __construct(
        private readonly NoteRepository $notes,
        private readonly JmapNoteWriter $writer,
    ) {}

    public static function name(): string
    {
        return 'Note/set';
    }

    public static function capability(): string
    {
        return JmapCapabilities::NOTES;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $oldState = JmapAccountStateCodec::compose($this->notes->notebookSyncTokens($username));
        $this->guardIfInState($args, $oldState);
        [$create, $update, $destroy] = $this->setOperations($args);
        $ifMatch = self::ifMatchArgument($args['wgw:ifMatch'] ?? null, 'note');

        $result = ['created' => [], 'updated' => [], 'destroyed' => [], 'notCreated' => [], 'notUpdated' => [], 'notDestroyed' => []];
        foreach ($create as $creationId => $note) {
            [$created, $error] = is_array($note) ? $this->writer->create($username, $note) : [null, self::notAnObject()];
            self::record($result, 'created', 'notCreated', (string) $creationId, $created, $error);
        }
        foreach ($update as $noteId => $patch) {
            $noteId = (string) $noteId;
            [$updated, $error] = is_array($patch) ? $this->writer->update($username, $noteId, $patch, $ifMatch[$noteId] ?? null) : [null, self::notAnObject()];
            self::record($result, 'updated', 'notUpdated', $noteId, $updated, $error);
        }
        foreach ($destroy as $noteId) {
            if (! is_string($noteId) || $noteId === '') {
                continue;
            }
            $error = $this->writer->destroy($username, $noteId, $ifMatch[$noteId] ?? null);
            if ($error === null) {
                $result['destroyed'][] = $noteId;
            } else {
                $result['notDestroyed'][$noteId] = $error;
            }
        }

        return [
            'accountId' => $username,
            'oldState' => $oldState,
            'newState' => JmapAccountStateCodec::compose($this->notes->notebookSyncTokens($username)),
        ] + $result;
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
        return ['type' => 'invalidProperties', 'description' => 'Expected a Note object.', 'properties' => []];
    }
}
