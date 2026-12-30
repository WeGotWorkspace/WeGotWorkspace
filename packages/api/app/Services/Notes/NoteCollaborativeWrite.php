<?php

declare(strict_types=1);

namespace App\Services\Notes;

use App\Dav\Server\WgwCalendarBackendFactory;
use App\Exceptions\ApiHttpException;
use App\Models\CalendarInstance;
use App\Models\CalendarObject;
use App\Services\Calendars\CalendarCollectionAccess;
use App\Services\Collab\CollabTextState;
use App\Services\Collab\Log\CollabLogFrame;
use App\Services\Collab\Log\CollabLogIds;
use App\Services\Collab\Log\CollabTextLog;
use App\Services\Collab\Log\CollabUpdateLog;
use App\Services\Notes\Conversion\NoteJournalConverter;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\QueryException;
use PDOException;

/**
 * Collaborative note save. Same request the Docs save already sends:
 * markdown plus the full Yjs state, guarded by the state ETag.
 */
final class NoteCollaborativeWrite
{
    public function __construct(
        private readonly WgwCalendarBackendFactory $backends,
        private readonly NoteRepository $notes,
        private readonly NoteJournalConverter $converter,
        private readonly CalendarCollectionAccess $collectionAccess,
        private readonly CollabTextState $core,
        private readonly NoteTextFields $fields,
        private readonly CollabTextLog $textLog,
    ) {}

    /**
     * @param  array{markdown: string, yjs: string, title?: string}  $body
     */
    public function put(
        string $username,
        string $noteId,
        array $body,
        ?string $ifMatch,
        ?string $ifNoneMatch,
        ?string $externalWriteSeen = null,
    ): string {
        $located = $this->notes->findAccessibleNote($username, $noteId);
        if ($located === null) {
            throw new ApiHttpException(404, 'Note not found.', 'not_found');
        }
        $this->collectionAccess->assertCollectionWritable($located['instance'], 'This notebook is read-only.');

        $bytes = $body['yjs'];
        /** @var array{instance: CalendarInstance, object: CalendarObject, etag: string} $written */
        $written = $this->core->locked(
            $this->fields,
            $located['object'],
            'Note not found.',
            function (CalendarObject $object, ?Model $stored) use (
                $located,
                $noteId,
                $body,
                $bytes,
                $ifMatch,
                $ifNoneMatch,
                $externalWriteSeen,
            ): array {
                $storedEtag = $stored === null ? null : $this->core->stateEtag($stored);
                $this->core->assertStatePrecondition($ifMatch, $ifNoneMatch, $storedEtag);
                NoteArchiveGuard::assertNotArchived($this->converter, $object);
                $this->core->assertNoUnseenExternalWrite($this->fields, $stored, $object, $externalWriteSeen);
                $this->core->assertStateSize($this->fields, $bytes);

                $instance = $located['instance'];
                $object = $this->writeNote($instance, $object, $noteId, $body['markdown'], $body['title'] ?? null, array_key_exists('title', $body));

                return [
                    'instance' => $instance,
                    'object' => $object,
                    'etag' => $this->core->store($this->fields, $object, $bytes),
                ];
            },
        );

        $this->notes->announceWritten($username, $written['instance'], $written['object']);

        return $written['etag'];
    }

    /**
     * #2446: the note's state plus its update log, framed.
     *
     * @return array{body: string, etag: string, externalWrite: bool, stateContentTag: string|null}
     */
    public function logLoad(string $username, string $noteId): array
    {
        $located = $this->locate($username, $noteId);

        return $this->core->locked(
            $this->fields,
            $located['object'],
            'Note not found.',
            fn (CalendarObject $object, ?Model $stored): array => $this->textLog->load($this->fields, $object, $stored, CollabLogIds::note((int) $object->id)),
        );
    }

    /** #2446 phase 2: an old client never loads or replaces the state of a note with a log or past `e0`. */
    public function assertLegacyClientAllowed(string $username, string $noteId): void
    {
        if (CollabUpdateLog::epochsEnabled()) {
            $this->textLog->assertLegacyClientAllowed(CollabLogIds::note((int) $this->locate($username, $noteId)['object']->id));
        }
    }

    /** #2446: an archived epoch of the note, or `410 epoch_archive_gone`. */
    public function logArchive(string $username, string $noteId, string $epoch): string
    {
        $located = $this->locate($username, $noteId);

        return $this->textLog->archive(CollabLogIds::note((int) $located['object']->id), $epoch);
    }

    /**
     * #2446: append one update (`$fold` false), or fold or compact the state.
     *
     * @return array<string, mixed>
     */
    public function logWrite(
        string $username,
        string $noteId,
        CollabLogFrame $frame,
        bool $fold,
        ?string $ifMatch,
        ?string $ifNoneMatch,
        ?string $externalWriteSeen,
    ): array {
        $located = $this->locate($username, $noteId);
        $this->collectionAccess->assertCollectionWritable($located['instance'], 'This notebook is read-only.');
        $wroteText = false;
        $result = $this->core->locked(
            $this->fields,
            $located['object'],
            'Note not found.',
            function (CalendarObject $object, ?Model $stored) use ($located, $noteId, $frame, $fold, $ifMatch, $ifNoneMatch, $externalWriteSeen, &$wroteText): array {
                NoteArchiveGuard::assertNotArchived($this->converter, $object);
                $writeText = function (string $markdown, ?string $title) use ($located, $object, $noteId, &$wroteText): CalendarObject {
                    $wroteText = true;

                    return $this->writeNote($located['instance'], $object, $noteId, $markdown, $title, $title !== null);
                };
                $documentId = CollabLogIds::note((int) $object->id);

                return $fold
                    ? $this->textLog->fold($this->fields, $object, $stored, $documentId, $frame, $ifMatch, $ifNoneMatch, $externalWriteSeen, $writeText)
                    : $this->textLog->append($this->fields, $object, $stored, $documentId, $frame, $externalWriteSeen, $writeText);
            },
        );
        if ($wroteText) {
            $object = CalendarObject::query()->whereKey($located['object']->getKey())->first();
            if ($object !== null) {
                $this->notes->announceWritten($username, $located['instance'], $object);
            }
        }

        return $result;
    }

    /**
     * @return array{instance: CalendarInstance, object: CalendarObject}
     */
    private function locate(string $username, string $noteId): array
    {
        $located = $this->notes->findAccessibleNote($username, $noteId);
        if ($located === null) {
            throw new ApiHttpException(404, 'Note not found.', 'not_found');
        }

        return $located;
    }

    /** Write the body (and title) into the journal and return the stored object. */
    private function writeNote(CalendarInstance $instance, CalendarObject $object, string $noteId, string $markdown, ?string $title, bool $withTitle): CalendarObject
    {
        $patch = ['body' => $markdown];
        if ($withTitle) {
            $patch['title'] = $title;
        }
        $raw = is_string($object->calendardata) ? $object->calendardata : (string) $object->calendardata;
        $ics = $this->converter->mergeIntoIcs($raw, $patch);
        try {
            $this->backends->calBackend()->updateCalendarObject(
                [(int) $instance->calendarid, (int) $instance->id],
                (string) $object->uri,
                $ics,
            );
        } catch (QueryException|PDOException $exception) {
            NoteUidConflict::throwIf($exception);
            throw $exception;
        }

        $updated = CalendarObject::query()
            ->where('calendarid', (int) $instance->calendarid)
            ->where('uid', $noteId)
            ->first();
        if ($updated === null) {
            throw new ApiHttpException(500, 'Could not load updated note.', 'server_error');
        }

        return $updated;
    }
}
