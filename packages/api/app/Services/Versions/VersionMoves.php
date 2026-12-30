<?php

declare(strict_types=1);

namespace App\Services\Versions;

use App\Models\FileVersionSwap;
use App\Models\JmapFileNode;
use Illuminate\Support\Facades\Log;

/**
 * Version history across WebDAV moves (spec § Recording, Save swap):
 *
 * - A MOVE over an existing file: the overwritten file's head gets a forced
 *   seal before the move, and the moved node adopts its history after it.
 * - A save swap: `doc` → `doc~` writes a ledger row; a temp file moved onto
 *   `doc` later finds the document by the overwritten node, or by a ledger
 *   row younger than 10 minutes, and adopts its history, dropping its own.
 *
 * A move that keeps the node (rename, trash) needs nothing: history follows
 * the node id. Every step is best effort, like the rest of the bookkeeping.
 */
final class VersionMoves
{
    public function __construct(
        private readonly VersionRecorder $recorder,
        private readonly VersionLocks $locks,
        private readonly VersionStore $store,
    ) {}

    /** Before the bytes move: the forced seal of the document a move will overwrite. */
    public function beforeMove(string $fromKey, string $toKey, bool $saveSwap, ?WriteActor $actor): void
    {
        $target = $this->documentAt($toKey, $saveSwap);
        $moved = $this->liveFile($fromKey);
        if ($target !== null && ($moved === null || (string) $moved->node_id !== (string) $target->node_id)) {
            $this->recorder->beforeWrite($target, $actor, WriteKind::Outside);
        }
    }

    /**
     * After the bytes moved and before the index re-keys: the moved node
     * adopts the overwritten document's history. Returns a step to run once
     * the index has moved, which records a swap's new content and the ledger.
     *
     * @return \Closure(?JmapFileNode): void
     */
    public function afterMove(string $fromKey, string $toKey, bool $saveSwap, ?WriteActor $actor): \Closure
    {
        $moved = $this->liveFile($fromKey);
        if ($moved === null) {
            return static function (?JmapFileNode $node): void {};
        }
        $movedId = (string) $moved->node_id;
        $target = $this->documentAt($toKey, $saveSwap);
        // A temp file moved onto a document is the document's new content: its own history goes.
        $tempOntoDocument = $saveSwap && self::isSwapTempName($fromKey);
        $adopted = false;
        if ($target !== null && (string) $target->node_id !== $movedId) {
            $this->attempt(fn () => $this->locks->with(
                [(string) $target->node_id, $movedId],
                fn () => $this->store->adopt((string) $target->node_id, $movedId, dropTarget: $tempOntoDocument),
            ));
            $adopted = true;
            $this->consumeLedger($toKey);
        }

        return function (?JmapFileNode $node) use ($fromKey, $toKey, $saveSwap, $tempOntoDocument, $adopted, $actor, $movedId): void {
            if ($tempOntoDocument && $adopted && $node !== null) {
                $this->recorder->afterWrite($node, null, $actor, WriteKind::Outside);
            }
            // Every document moved onto a temp name gets a ledger row, also when it overwrote an
            // old backup there: an editor that keeps its backup swaps `doc → doc~` over it on every save.
            if ($saveSwap && self::isSwapTempName($toKey) && ! self::isSwapTempName($fromKey)) {
                $this->attempt(fn () => $this->writeLedger($fromKey, $movedId));
            }
        };
    }

    /**
     * #2446: the document a save swap's temp file is about to replace, found
     * through the ledger (the node renamed away to its temp name), or null.
     * Read before {@see afterMove()} consumes the ledger row.
     */
    public function swappedDocument(string $fromKey, string $toKey): ?JmapFileNode
    {
        if (! self::isSwapTempName($fromKey) || $this->liveFile($toKey) !== null) {
            return null;
        }

        return $this->documentAt($toKey, true);
    }

    /** The live file that a move onto `$toKey` replaces: the node there, or a swap's ledger row. */
    private function documentAt(string $toKey, bool $saveSwap): ?JmapFileNode
    {
        $over = $this->liveFile($toKey);
        if ($over !== null || ! $saveSwap) {
            return $over;
        }
        $row = FileVersionSwap::query()
            ->where('path_key_hash', self::keyHash($toKey))
            ->where('created_at', '>=', now()->subSeconds(VersionLimits::SWAP_LEDGER_TTL_S))
            ->orderByDesc('id')
            ->first();
        if ($row === null || $row->path_key !== $toKey) {
            return null;
        }

        return JmapFileNode::query()->where('node_id', $row->document_id)->whereNull('deleted_at')->where('is_dir', false)->first();
    }

    private function liveFile(string $key): ?JmapFileNode
    {
        return JmapFileNode::query()->where('storage_key', $key)->whereNull('deleted_at')->where('is_dir', false)->first();
    }

    private function writeLedger(string $pathKey, string $documentId): void
    {
        FileVersionSwap::query()->where('created_at', '<', now()->subSeconds(VersionLimits::SWAP_LEDGER_TTL_S))->delete();
        FileVersionSwap::query()->create([
            'path_key_hash' => self::keyHash($pathKey),
            'path_key' => $pathKey,
            'document_id' => $documentId,
            'created_at' => now(),
        ]);
    }

    private function consumeLedger(string $pathKey): void
    {
        $this->attempt(fn () => FileVersionSwap::query()->where('path_key_hash', self::keyHash($pathKey))->delete());
    }

    /**
     * Office and editor temp names (`~doc`, `doc~`, `doc.tmp`, `.~lock.doc#`,
     * `.#doc`). The one list for the DAV save-swap check and the ledger.
     */
    public static function isSwapTempName(?string $key): bool
    {
        if ($key === null) {
            return false;
        }
        $name = basename($key);
        if ($name === '' || $name === '.' || $name === '..') {
            return false;
        }

        return str_starts_with($name, '~') || str_ends_with($name, '.tmp')
            || str_starts_with($name, '.~lock.') || str_ends_with($name, '~') || str_starts_with($name, '.#');
    }

    private static function keyHash(string $key): string
    {
        return hash('sha256', $key);
    }

    private function attempt(callable $fn): void
    {
        try {
            $fn();
        } catch (\Throwable $e) {
            Log::error('file_version_record_failed', ['step' => 'move', 'error' => $e->getMessage()]);
        }
    }
}
