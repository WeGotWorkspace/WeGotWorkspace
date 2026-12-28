<?php

declare(strict_types=1);

namespace App\Services\Collab\Log;

use App\Http\Middleware\AuthenticateWgwApi;
use App\Services\Collab\DocCollabDocumentService;
use App\Services\Collab\DocYjsStateStore;
use App\Services\Versions\CollabVersionSave;
use App\Storage\StoragePaths;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/**
 * The collab log routes of Docs and Sheets (#2446, spec § API): load, append,
 * fold, compact and archive over `files/collaboration`. Auth, room policy,
 * the opened-node check, the document lock and the outside-write check are
 * those of today's collab save ({@see DocCollabDocumentService}).
 *
 * The base is the `.{name}.yjs` sidecar; the log is keyed by the FileNode id.
 */
final class DocCollabLog
{
    public function __construct(
        private readonly DocCollabDocumentService $documents,
        private readonly DocYjsStateStore $states,
        private readonly CollabUpdateLog $log,
        private readonly StoragePaths $paths,
    ) {}

    /**
     * @return array{body: string, etag: string, externalWrite: bool, versionHeaders: array<string, string>}
     */
    public function load(Request $request, string $room): array
    {
        $virtual = $this->documents->resolveReadablePath($request, $room);
        $documentKey = $this->paths->virtualToStorageKey($virtual);
        $sidecarKey = $this->sidecarKey($virtual);
        // The writers' lock: base, position and entries must come from one generation.
        $lock = $this->documents->acquireDocumentLock($sidecarKey);
        try {
            $base = $this->documents->readSidecarBytes($sidecarKey);
            $nodeId = CollabLogIds::fileNodeAt($documentKey);
            $position = $nodeId === null ? new CollabLogPosition : $this->log->position($nodeId);
            $entries = $nodeId === null ? [] : $this->log->readEntries($this->log->entries($nodeId, $position->epoch));
            $header = $this->header($position, $base, $documentKey);
            $externalWrite = $base !== null && $this->states->isExternalWrite($documentKey, $base);
            $versionHeaders = $this->documents->versionHeaders($request, $room, null, (string) $base);
        } finally {
            $lock->release();
        }

        return [
            'body' => CollabLogFrame::encode($header, (string) $base, $entries),
            'etag' => $position->documentTag($base),
            'externalWrite' => $externalWrite,
            'versionHeaders' => $versionHeaders,
        ];
    }

    /** The archived epoch, framed like a load, or `410 epoch_archive_gone`. Same auth as load. */
    public function archive(Request $request, string $room, string $epoch): string
    {
        $virtual = $this->documents->resolveReadablePath($request, $room);
        $nodeId = CollabLogIds::fileNodeAt($this->paths->virtualToStorageKey($virtual));
        if ($nodeId === null) {
            throw new CollabLogProblem(410, 'epoch_archive_gone');
        }

        return $this->log->archive($nodeId, $epoch);
    }

    /**
     * Store one update after the last one, and the text when the frame
     * carries it and `textMatch` still names the stored text.
     *
     * @return array<string, mixed>
     */
    public function append(Request $request, string $room, string $body): array
    {
        $virtual = $this->documents->resolveWritablePath($request, $room);
        CollabUpdateLog::assertEpochsEnabled();
        $frame = CollabLogFrame::parse($body, CollabUpdateLog::MAX_UPDATE_BYTES, 'collab_update_too_large', $this->documents->maxTextBytes($virtual));
        $openedNodeId = $this->documents->openedNodeId($request);
        $documentKey = $this->paths->virtualToStorageKey($virtual);
        $sidecarKey = $this->sidecarKey($virtual);
        $versionOptions = $frame->text !== null ? $this->documents->versionOptions($request, $documentKey) : CollabVersionSave::NONE;
        $lock = $this->documents->acquireDocumentLock($sidecarKey);
        try {
            $this->documents->assertOpenedFileIsStillHere($openedNodeId, $documentKey);
            $base = $this->documents->readSidecarBytes($sidecarKey);
            $this->documents->assertNoUnseenExternalWrite($request, $documentKey, $base);
            $nodeId = $this->documents->logDocumentId($documentKey);
            if ($nodeId === null) {
                // No node, no log: the client saves full state instead.
                throw new CollabLogProblem(409, 'epochs_disabled');
            }
            $position = $this->log->append($nodeId, $frame->epoch, $frame->yjs, strlen((string) $base));
            $text = $this->writeTextIfCurrent($request, $documentKey, $frame, $base, $versionOptions);

            return [
                'epoch' => $position->epoch,
                'seq' => $position->lastSeq,
                'etag' => $position->documentTag($base),
                ...$text,
            ];
        } finally {
            $lock->release();
        }
    }

    /**
     * Fold (`foldsThrough`) or compact (`compactFrom`): replace the base under
     * `If-Match` on the base tag. A fold drops the entries it holds; a
     * compaction archives the old epoch and starts a new one.
     *
     * @return array<string, mixed>
     */
    public function fold(Request $request, string $room, string $body): array
    {
        $virtual = $this->documents->resolveWritablePath($request, $room);
        $frame = CollabLogFrame::parse($body, $this->documents->maxBaseBytes($virtual), 'collab_base_too_large', $this->documents->maxTextBytes($virtual));
        $foldsThrough = (int) $frame->int('foldsThrough', true);
        $compactFrom = $frame->epochField('compactFrom');
        $compactedBytes = $compactFrom === null ? null : (int) $frame->int('compactedBytes', true);
        if ($compactFrom !== null) {
            CollabUpdateLog::assertEpochsEnabled();
        }
        $this->assertPreconditionSent($request);
        $openedNodeId = $this->documents->openedNodeId($request);
        $documentKey = $this->paths->virtualToStorageKey($virtual);
        $sidecarKey = $this->sidecarKey($virtual);
        $versionOptions = $frame->text !== null ? $this->documents->versionOptions($request, $documentKey) : CollabVersionSave::NONE;
        $lock = $this->documents->acquireDocumentLock($sidecarKey);
        try {
            $this->documents->assertOpenedFileIsStillHere($openedNodeId, $documentKey);
            $this->documents->assertSidecarPrecondition($request, $sidecarKey, true);
            $previous = $this->documents->readSidecarBytes($sidecarKey);
            $this->documents->assertNoUnseenExternalWrite($request, $documentKey, $previous);
            $nodeId = $this->documents->logDocumentId($documentKey);
            if ($nodeId === null && $compactFrom !== null) {
                throw new CollabLogProblem(409, 'epochs_disabled');
            }
            $before = $nodeId === null ? new CollabLogPosition : $this->log->assertEpoch($nodeId, $compactFrom ?? $frame->epoch);
            if ($foldsThrough > $before->lastSeq || ($compactFrom !== null && $foldsThrough !== $before->lastSeq)) {
                throw $compactFrom !== null
                    ? new CollabLogProblem(412, 'precondition_failed', 'Entries were appended after foldsThrough.')
                    : new CollabLogProblem(400, 'invalid_fold', 'foldsThrough is past the last stored entry.');
            }

            $this->writeBase($sidecarKey, $frame->yjs);
            try {
                // One transaction: a failure puts the folded entries back with the old sidecar.
                $position = DB::connection('wgw')->transaction(fn (): CollabLogPosition => match (true) {
                    $nodeId === null => $before,
                    $compactFrom !== null => $this->log->compact($nodeId, $compactFrom, $frame->epoch, $foldsThrough, (string) $previous, sha1($frame->yjs), (int) $compactedBytes),
                    default => $this->log->fold($nodeId, $frame->epoch, $foldsThrough, sha1($frame->yjs)),
                });
            } catch (\Throwable $e) {
                $this->documents->restoreSidecar($sidecarKey, $previous);
                throw $e;
            }
            $text = $this->writeTextIfCurrent($request, $documentKey, $frame, $frame->yjs, $versionOptions);

            return [
                'epoch' => $position->epoch,
                'lastSeq' => $position->lastSeq,
                'etag' => $position->documentTag($frame->yjs),
                'baseEtag' => DocCollabDocumentService::sidecarEtag($frame->yjs),
                ...$text,
            ];
        } finally {
            $lock->release();
        }
    }

    /**
     * The text rides on the write only while `textMatch` names the stored
     * text. A stale tag keeps the Yjs part and skips the text, so a delayed
     * or retried write never puts older text over newer text. Without text
     * the link triple moves forward and the text link stays.
     *
     * @param  array{restoredFrom: string|null, mergesCheckpoint: string|null, editors: list<string>}  $versionOptions
     * @return array<string, mixed>
     */
    private function writeTextIfCurrent(Request $request, string $documentKey, CollabLogFrame $frame, ?string $base, array $versionOptions): array
    {
        if ($frame->text === null) {
            if ($base !== null) {
                $this->states->recordSidecar($documentKey, $base);
            }

            return [];
        }
        $current = $this->states->storedContentTag($documentKey);
        if (! self::sameTag((string) $frame->textMatch, $current)) {
            if ($base !== null) {
                $this->states->recordSidecar($documentKey, $base);
            }

            return ['textWritten' => false, 'contentTag' => $current];
        }
        $text = $frame->text;
        $version = $this->documents->writeText(
            $this->username($request),
            $documentKey,
            $text,
            $versionOptions,
            static function (): void {},
            function () use ($documentKey, $text, $base): void {
                if ($base !== null) {
                    $this->states->record($documentKey, $text, $base);
                }
            },
        );

        return ['textWritten' => true, 'contentTag' => DocYjsStateStore::contentEtag($text), ...$version];
    }

    /**
     * @return array<string, mixed>
     */
    private function header(CollabLogPosition $position, ?string $base, string $documentKey): array
    {
        return [
            'epoch' => $position->epoch,
            'parent' => $position->parent,
            'baseEtag' => $base === null ? null : DocCollabDocumentService::sidecarEtag($base),
            'lastSeq' => $position->lastSeq,
            'contentTag' => $this->states->storedContentTag($documentKey),
            'compactedBytes' => $position->compactedBytes,
            'mode' => CollabUpdateLog::mode(),
        ];
    }

    /** Fold and compact take a required precondition: `If-Match` on the base, or `If-None-Match: *` for the first base. */
    private function assertPreconditionSent(Request $request): void
    {
        if (trim((string) $request->headers->get('If-Match', '')) === '' && trim((string) $request->headers->get('If-None-Match', '')) === '') {
            throw new CollabLogProblem(428, 'precondition_required');
        }
    }

    private function writeBase(string $sidecarKey, string $bytes): void
    {
        $this->documents->restoreSidecar($sidecarKey, $bytes === '' ? null : $bytes);
    }

    private function username(Request $request): string
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        return is_array($principal) && is_string($principal['username'] ?? null) ? $principal['username'] : '';
    }

    private function sidecarKey(string $virtual): string
    {
        return $this->paths->virtualToStorageKey($this->documents->yjsSidecarPath($virtual));
    }

    /** Tags compare without quotes or a weak prefix. */
    public static function sameTag(string $a, string $b): bool
    {
        $strip = static fn (string $t): string => trim(str_starts_with(trim($t), 'W/') ? substr(trim($t), 2) : trim($t), '"');

        return $strip($a) !== '' && hash_equals($strip($b), $strip($a));
    }
}
