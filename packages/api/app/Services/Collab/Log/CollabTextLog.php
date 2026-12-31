<?php

declare(strict_types=1);

namespace App\Services\Collab\Log;

use App\Models\CalendarObject;
use App\Services\Collab\CollabTextFields;
use App\Services\Collab\CollabTextState;
use App\Services\Collab\DocCollabDocumentService;
use Illuminate\Database\Eloquent\Model;

/**
 * The collab log of a text-fields document (Notes, Tasks; #2446 spec §
 * Text-fields documents) on top of the live-text core. The base is the
 * state row; the log is keyed by the text-fields id. The app locates the
 * object, checks write access, takes the core's lock and writes its own text
 * (the calendar object); this class does the log and state steps under that
 * lock.
 *
 * The outside-write link follows the Docs rule: a write that carries text
 * refreshes `object_etag` and `content_etag` from the object it wrote; a
 * write without text never refreshes them, so an outside change stays flagged.
 */
final class CollabTextLog
{
    /** Text-fields hard base cap (#2446): the stored state of a note or task. */
    public const MAX_BASE_BYTES = 2_097_152;

    /** The text part: a note body or task description. */
    public const MAX_TEXT_BYTES = 2_097_152;

    public function __construct(
        private readonly CollabUpdateLog $log,
        private readonly CollabTextState $core,
    ) {}

    public static function parseAppend(string $body): CollabLogFrame
    {
        return CollabLogFrame::parse($body, CollabUpdateLog::MAX_UPDATE_BYTES, 'collab_update_too_large', self::MAX_TEXT_BYTES);
    }

    public static function parseFold(string $body): CollabLogFrame
    {
        return CollabLogFrame::parse($body, self::MAX_BASE_BYTES, 'collab_base_too_large', self::MAX_TEXT_BYTES);
    }

    /**
     * Under the core's lock, with the state row it passes, so the base, the
     * position and the entries come from one generation.
     *
     * `stateContentTag` names the text the stored state was written from, as the
     * legacy read's `X-Wgw-Content-Tag` does (#2208): a client compares the state
     * with the text only when both come from one save.
     *
     * @return array{body: string, etag: string, externalWrite: bool, stateContentTag: string|null}
     */
    public function load(CollabTextFields $app, CalendarObject $object, ?Model $row, string $documentId): array
    {
        $base = $row === null ? null : $this->core->stateBytes($row);
        $position = $this->log->position($documentId);
        $header = [
            'epoch' => $position->epoch,
            'parent' => $position->parent,
            'baseEtag' => $row === null ? null : $this->core->stateEtag($row),
            'lastSeq' => $position->lastSeq,
            'contentTag' => $this->core->contentTag($app, $object),
            'compactedBytes' => $position->compactedBytes,
            'mode' => CollabUpdateLog::mode(),
        ];

        return [
            'body' => CollabLogFrame::encode($header, (string) $base, $this->log->readEntries($this->log->entries($documentId, $position->epoch))),
            'etag' => $position->documentTag($base),
            'externalWrite' => $row !== null && $this->core->isExternalContentWrite($app, $row, $object),
            'stateContentTag' => $row === null ? null : $this->core->stateContentTag($row),
        ];
    }

    /**
     * Under the core's lock. `$writeText` writes the text (and title) into
     * the object and returns the object as stored.
     *
     * @param  callable(string, ?string): CalendarObject  $writeText
     * @return array<string, mixed>
     */
    public function append(
        CollabTextFields $app,
        CalendarObject $object,
        ?Model $row,
        string $documentId,
        CollabLogFrame $frame,
        ?string $externalWriteSeen,
        callable $writeText,
    ): array {
        CollabUpdateLog::assertEpochsEnabled();
        $this->core->assertNoUnseenExternalWrite($app, $row, $object, $externalWriteSeen);
        $base = $row === null ? null : $this->core->stateBytes($row);
        $position = $this->log->append($documentId, $frame->epoch, $frame->yjs, strlen((string) $base), (int) $object->id);
        $text = [];
        if ($frame->text !== null) {
            $current = $this->core->contentTag($app, $object);
            // Without a state row the text waits for the first fold, which names the text it seeded from.
            if ($row !== null && DocCollabLog::sameTag((string) $frame->textMatch, $current)) {
                $written = $writeText($frame->text, $frame->title);
                $this->core->store($app, $written, (string) $base);
                $text = ['textWritten' => true, 'contentTag' => $this->core->contentTag($app, $written)];
            } else {
                $text = ['textWritten' => false, 'contentTag' => $current];
            }
        }

        return ['epoch' => $position->epoch, 'seq' => $position->lastSeq, 'etag' => $position->documentTag($base), ...$text];
    }

    /**
     * Fold or compact, under the core's lock. The base precondition is the
     * state tag, as for today's full save, and is required.
     *
     * @param  callable(string, ?string): CalendarObject  $writeText
     * @return array<string, mixed>
     */
    public function fold(
        CollabTextFields $app,
        CalendarObject $object,
        ?Model $row,
        string $documentId,
        CollabLogFrame $frame,
        ?string $ifMatch,
        ?string $ifNoneMatch,
        ?string $externalWriteSeen,
        callable $writeText,
    ): array {
        $foldsThrough = (int) $frame->int('foldsThrough', true);
        $compactFrom = $frame->epochField('compactFrom');
        $compactedBytes = $compactFrom === null ? null : (int) $frame->int('compactedBytes', true);
        if ($compactFrom !== null) {
            CollabUpdateLog::assertEpochsEnabled();
        }
        if (trim((string) $ifMatch) === '' && trim((string) $ifNoneMatch) === '') {
            throw new CollabLogProblem(428, 'precondition_required');
        }
        $this->core->assertStatePrecondition($ifMatch, $ifNoneMatch, $row === null ? null : $this->core->stateEtag($row));
        $this->core->assertNoUnseenExternalWrite($app, $row, $object, $externalWriteSeen);
        $before = $this->log->assertEpoch($documentId, $compactFrom ?? $frame->epoch);
        if ($compactFrom !== null && $foldsThrough !== $before->lastSeq) {
            throw new CollabLogProblem(412, 'precondition_failed', 'Entries were appended after foldsThrough.');
        }
        if ($foldsThrough > $before->lastSeq) {
            throw new CollabLogProblem(400, 'invalid_fold', 'foldsThrough is past the last stored entry.');
        }

        $previous = $row === null ? '' : $this->core->stateBytes($row);
        $text = [];
        $current = $this->core->contentTag($app, $object);
        if ($frame->text !== null && DocCollabLog::sameTag((string) $frame->textMatch, $current)) {
            $written = $writeText($frame->text, $frame->title);
            $this->core->store($app, $written, $frame->yjs);
            $text = ['textWritten' => true, 'contentTag' => $this->core->contentTag($app, $written)];
        } else {
            $this->storeBaseOnly($app, $object, $row, $frame->yjs);
            if ($frame->text !== null) {
                $text = ['textWritten' => false, 'contentTag' => $current];
            }
        }
        $position = $compactFrom !== null
            ? $this->log->compact($documentId, $compactFrom, $frame->epoch, $foldsThrough, $previous, sha1($frame->yjs), (int) $compactedBytes, (int) $object->id)
            : $this->log->fold($documentId, $frame->epoch, $foldsThrough, sha1($frame->yjs), (int) $object->id);

        return [
            'epoch' => $position->epoch,
            'lastSeq' => $position->lastSeq,
            'etag' => $position->documentTag($frame->yjs),
            'baseEtag' => DocCollabDocumentService::sidecarEtag($frame->yjs),
            ...$text,
        ];
    }

    /** The archived epoch, framed like a load, or `410 epoch_archive_gone`. */
    public function archive(string $documentId, string $epoch): string
    {
        return $this->log->archive($documentId, $epoch);
    }

    /** Phase 2: `409 client_outdated` for an old client on a document with a log or past `e0`. */
    public function assertLegacyClientAllowed(string $documentId): void
    {
        if (CollabUpdateLog::epochsEnabled() && ! $this->log->isLegacyCompatible($documentId)) {
            throw new CollabLogProblem(409, 'client_outdated');
        }
    }

    /** Drop the log and archives of a text-fields document whose state row goes. */
    public function purge(string $documentId): void
    {
        $this->log->purge([$documentId]);
    }

    /**
     * A write without text: the state moves, the tags stay. A first state
     * takes the tags of the object it was seeded from, as a first save does.
     */
    private function storeBaseOnly(CollabTextFields $app, CalendarObject $object, ?Model $row, string $base): void
    {
        if ($row === null) {
            $this->core->store($app, $object, $base);

            return;
        }
        $this->core->assertStateSize($app, $base);
        $row->setAttribute('state', $base);
        $row->save();
    }
}
