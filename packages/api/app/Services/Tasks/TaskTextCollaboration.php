<?php

declare(strict_types=1);

namespace App\Services\Tasks;

use App\Exceptions\ApiHttpException;
use App\Models\CalendarObject;
use App\Services\Calendars\CalendarCollectionAccess;
use App\Services\Collab\CollabTextState;
use App\Services\Collab\Log\CollabLogFrame;
use App\Services\Collab\Log\CollabLogIds;
use App\Services\Collab\Log\CollabTextLog;
use App\Services\Collab\Log\CollabUpdateLog;
use App\Services\Tasks\Conversion\IcsJmapTaskConverter;
use Illuminate\Database\Eloquent\Model;

/**
 * The live title and description of a task (#2208), on the live-text core
 * Notes uses. The save is a title and description patch on the shared task
 * write path, so every rule of a REST `PATCH` runs for it too.
 */
final class TaskTextCollaboration
{
    public function __construct(
        private readonly TaskRepository $tasks,
        private readonly TaskLocator $locator,
        private readonly TaskTextFields $fields,
        private readonly CollabTextState $core,
        private readonly CollabTextLog $textLog,
        private readonly CalendarCollectionAccess $collectionAccess,
    ) {}

    /**
     * The text the room seeds from, the room key, and the tags a first save
     * names: `contentTag` (sent as the response ETag) and `objectEtag`.
     *
     * @return array{title: string, description: string, room: string, objectEtag: string, contentTag: string}
     */
    public function text(string $username, string $taskId): array
    {
        [$object, $fields] = $this->locate($username, $taskId);
        $text = $fields->text($object);
        if ($text['uid'] === '') {
            throw new ApiHttpException(404, 'Task not found.', 'not_found');
        }

        return [
            'title' => $text['title'],
            'description' => $text['description'],
            'room' => self::roomKey((int) $object->calendarid, $text['uid']),
            'objectEtag' => $this->core->objectEtag($object),
            'contentTag' => $this->core->contentTag($fields, $object),
        ];
    }

    /**
     * Raw Yjs bytes of the task's stored state, or null when it has none.
     *
     * @return array{bytes: string, etag: string, externalWrite: bool, contentTag: string|null}|null
     */
    public function yjsSnapshot(string $username, string $taskId): ?array
    {
        [$object, $fields] = $this->locate($username, $taskId);
        $row = $fields->findState($object);
        if ($row === null) {
            return null;
        }

        return [
            'bytes' => $this->core->stateBytes($row),
            'etag' => $this->core->stateEtag($row),
            'externalWrite' => $this->core->isExternalContentWrite($fields, $row, $object),
            'contentTag' => $this->core->stateContentTag($row),
        ];
    }

    /**
     * Save the title, description and state; returns the new state tag.
     * Without a stored state the save must name, in `X-Wgw-External-Write`,
     * the content tag it seeded from: the core refuses it when the text has
     * moved on since.
     */
    public function put(
        string $username,
        string $taskId,
        string $title,
        string $description,
        string $bytes,
        ?string $ifMatch,
        ?string $ifNoneMatch,
        ?string $externalWriteSeen,
    ): string {
        $fields = $this->fields->forComponent(IcsJmapTaskConverter::parseTaskId($taskId)['vtodoUid']);
        $this->assertLegacyClientAllowed($username, $taskId);
        $etag = '';
        $this->tasks->patchText(
            $username,
            $taskId,
            ['title' => $title, 'description' => $description === '' ? null : $description],
            function (CalendarObject $object, ?Model $state) use ($fields, $bytes, $ifMatch, $ifNoneMatch, $externalWriteSeen): void {
                $this->core->assertStatePrecondition($ifMatch, $ifNoneMatch, $state === null ? null : $this->core->stateEtag($state));
                if ($state === null && trim((string) $externalWriteSeen) === '') {
                    throw new ApiHttpException(
                        428,
                        'A first save must name the text it started from in X-Wgw-External-Write.',
                        'precondition_required',
                    );
                }
                $this->core->assertNoUnseenExternalWrite($fields, $state, $object, $externalWriteSeen);
                $this->core->assertStateSize($fields, $bytes);
            },
            function (CalendarObject $updated) use ($fields, $bytes, &$etag): void {
                $etag = $this->core->store($fields, $updated, $bytes);
            },
        );

        return $etag;
    }

    /**
     * #2446: the task's state plus its update log, framed.
     *
     * @return array{body: string, etag: string, externalWrite: bool, stateContentTag: string|null}
     */
    public function logLoad(string $username, string $taskId): array
    {
        [$object, $fields, $documentId] = $this->locateLog($username, $taskId);

        return $this->core->locked(
            $fields,
            $object,
            'Task not found.',
            fn (CalendarObject $locked, ?Model $state): array => $this->textLog->load($fields, $locked, $state, $documentId),
        );
    }

    /** #2446: an archived epoch of the task's text, or `410 epoch_archive_gone`. */
    public function logArchive(string $username, string $taskId, string $epoch): string
    {
        return $this->textLog->archive($this->locateLog($username, $taskId)[2], $epoch);
    }

    /** #2446 phase 2: an old client never loads or replaces the state of a task with a log or past `e0`. */
    public function assertLegacyClientAllowed(string $username, string $taskId): void
    {
        if (CollabUpdateLog::epochsEnabled()) {
            $this->textLog->assertLegacyClientAllowed($this->locateLog($username, $taskId)[2]);
        }
    }

    /**
     * #2446: append one update (`$fold` false), or fold or compact the state.
     * The text rides on the shared task write path, so every rule of a REST
     * `PATCH` runs for it too.
     *
     * @return array<string, mixed>
     */
    public function logWrite(
        string $username,
        string $taskId,
        CollabLogFrame $frame,
        bool $fold,
        ?string $ifMatch,
        ?string $ifNoneMatch,
        ?string $externalWriteSeen,
    ): array {
        $located = $this->locator->find($username, $taskId);
        if ($located === null) {
            throw new ApiHttpException(404, 'Task not found.', 'not_found');
        }
        $this->collectionAccess->assertCollectionWritable($located['instance'], 'This task list is read-only.');
        $fields = $this->fields->forComponent($located['vtodoUid']);

        return $this->core->locked($fields, $located['object'], 'Task not found.', function (CalendarObject $object, ?Model $state) use (
            $username, $taskId, $frame, $fold, $ifMatch, $ifNoneMatch, $externalWriteSeen, $fields,
        ): array {
            $uid = $fields->text($object)['uid'];
            if ($uid === '') {
                throw new ApiHttpException(404, 'Task not found.', 'not_found');
            }
            // A first base must name the text it was seeded from; an append's text is guarded by textMatch.
            if ($fold && $state === null && trim((string) $externalWriteSeen) === '') {
                throw new ApiHttpException(428, 'A first save must name the text it started from in X-Wgw-External-Write.', 'precondition_required');
            }
            $writeText = function (string $description, ?string $title) use ($username, $taskId, $fields, $object): CalendarObject {
                $title ??= $fields->text($object)['title'];
                if (trim($title) === '') {
                    throw new ApiHttpException(422, 'A task needs a title.', 'title_required');
                }
                $written = $object;
                $this->tasks->patchText(
                    $username,
                    $taskId,
                    ['title' => $title, 'description' => $description === '' ? null : $description],
                    static function (): void {},
                    static function (CalendarObject $updated) use (&$written): void {
                        $written = $updated;
                    },
                );

                return $written;
            };
            $documentId = CollabLogIds::task((int) $object->id, $uid);

            return $fold
                ? $this->textLog->fold($fields, $object, $state, $documentId, $frame, $ifMatch, $ifNoneMatch, $externalWriteSeen, $writeText)
                : $this->textLog->append($fields, $object, $state, $documentId, $frame, $externalWriteSeen, $writeText);
        });
    }

    /**
     * @return array{0: CalendarObject, 1: TaskTextFields, 2: string}
     */
    private function locateLog(string $username, string $taskId): array
    {
        [$object, $fields] = $this->locate($username, $taskId);
        $uid = $fields->text($object)['uid'];
        if ($uid === '') {
            throw new ApiHttpException(404, 'Task not found.', 'not_found');
        }

        return [$object, $fields, CollabLogIds::task((int) $object->id, $uid)];
    }

    /** `task:<calendarid>:<vtodo-uid>`: the calendar row is the same for every sharee. */
    public static function roomKey(int $calendarId, string $vtodoUid): string
    {
        return 'task:'.$calendarId.':'.$vtodoUid;
    }

    /**
     * @return array{0: CalendarObject, 1: TaskTextFields}
     */
    private function locate(string $username, string $taskId): array
    {
        $located = $this->locator->find($username, $taskId);
        if ($located === null) {
            throw new ApiHttpException(404, 'Task not found.', 'not_found');
        }

        return [$located['object'], $this->fields->forComponent($located['vtodoUid'])];
    }
}
