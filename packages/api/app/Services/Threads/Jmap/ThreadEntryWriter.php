<?php

declare(strict_types=1);

namespace App\Services\Threads\Jmap;

use App\Exceptions\ApiHttpException;
use App\Models\DocsThreadIndex;
use App\Services\Docs\DocsThreadRepository;
use App\Services\Jmap\JmapSetErrors;
use App\Services\Threads\ThreadEntryStore;
use App\Services\Threads\ThreadRepository;

/**
 * ThreadEntry/set writes (#3224) on the two thread stores. Every write goes through the
 * repository the removed REST routes used, so access, scope, idempotency, mentions, notifications and
 * the push state behave as before.
 *
 * - create: `subjectType`, `subjectId`, `body`, and `parentId` for a reply. A shared subject
 *   also takes `mentions` and `scopeId`; a Docs file takes `kind` (`comment` or `suggestion`),
 *   `changeId` and the anchor properties. A creation id that is a ULID becomes the entry id,
 *   so a retry with the same creation id stores nothing twice.
 * - update: `body` (shared subjects: the author edits), `toggleReaction` (an emoji; adds or
 *   removes the caller's reaction), and on a Docs root `resolved`, `archived` and the anchor
 *   properties. On a Docs file `changeId` names the suggestion root to change instead of the id.
 * - destroy: a shared subject's own entry becomes a tombstone (still returned by /get with
 *   `deletedAt`). Docs entries cannot be deleted.
 */
final class ThreadEntryWriter
{
    private const CREATE = ['subjectType', 'subjectId', 'body', 'parentId'];

    private const SHARED_CREATE = ['mentions', 'scopeId'];

    private const DOCS_CREATE = ['kind', 'changeId', 'anchorText', 'anchorFrom', 'anchorTo', 'anchorOccurrence'];

    private const SHARED_UPDATE = ['body', 'toggleReaction'];

    private const DOCS_ROOT_UPDATE = ['resolved', 'archived', 'changeId', 'anchorText', 'anchorFrom', 'anchorTo'];

    public function __construct(
        private readonly ThreadEntryReader $reader,
        private readonly ThreadRepository $threads,
        private readonly DocsThreadRepository $docs,
    ) {}

    /**
     * @param  array<string, mixed>  $create
     * @return array{0: array<string, mixed>|null, 1: array<string, mixed>|null} the entry, or a SetError
     */
    public function create(string $username, string $creationId, array $create): array
    {
        return $this->attempt(function () use ($username, $creationId, $create): array {
            $subjectType = ThreadEntryInput::string($create, 'subjectType', 32, true) ?? '';
            $subjectId = ThreadEntryInput::string($create, 'subjectId', 0, true) ?? '';
            $id = ThreadEntryInput::entryId($creationId, ThreadEntryStore::freshUid());
            $body = ThreadEntryInput::string($create, 'body') ?? '';
            $parentId = ThreadEntryInput::string($create, 'parentId', 26);
            $parentId = $parentId === '' ? null : $parentId;

            if ($subjectType === ThreadEntryObjects::FILE) {
                ThreadEntryInput::only($create, [...self::CREATE, ...self::DOCS_CREATE]);
                $principal = $this->reader->principal($username);
                if ($parentId !== null) {
                    ThreadEntryInput::only($create, self::CREATE);

                    return $this->docEntry($this->docs->reply($principal, $subjectId, $parentId, ['id' => $id, 'body' => $body]), $id);
                }
                $thread = $this->docs->create($principal, $subjectId, ['id' => $id, 'body' => $body, ...ThreadEntryInput::docCreate($create)])['thread'];

                return $this->docEntry($thread, (string) $thread['id']);
            }

            ThreadEntryInput::only($create, [...self::CREATE, ...self::SHARED_CREATE]);
            [$type, $subject] = $this->reader->subject($username, $subjectType, $subjectId);
            $entry = $this->threads->post($type, $subject, $username, [
                'id' => $id,
                'body' => $body,
                'parentId' => $parentId,
                'scopeId' => ThreadEntryInput::string($create, 'scopeId', 255),
                'mentions' => ThreadEntryInput::mentions($create),
            ])['entry'];

            return ThreadEntryObjects::fromShared($entry, $subject);
        });
    }

    /**
     * @param  array<string, mixed>  $patch
     * @return array{0: array<string, mixed>|null, 1: array<string, mixed>|null}
     */
    public function update(string $username, string $id, array $patch): array
    {
        return $this->attempt(function () use ($username, $id, $patch): array {
            $located = $this->reader->locate($username, [$id]);
            foreach ($located['docs'] as $path => $rows) {
                return $this->updateDoc($username, (string) $path, $rows[$id], $patch);
            }
            foreach ($located['shared'] as $group) {
                ThreadEntryInput::only($patch, self::SHARED_UPDATE);
                $subject = $group['subject'];
                $entry = null;
                if (array_key_exists('body', $patch)) {
                    $entry = $this->threads->edit($subject, $username, $id, ThreadEntryInput::string($patch, 'body', 0, true) ?? '');
                }
                if (array_key_exists('toggleReaction', $patch)) {
                    $entry = $this->threads->toggleReaction($subject, $username, $id, ThreadEntryInput::emoji($patch));
                }

                return $entry === null
                    ? ($this->reader->entries($username, [$id])[$id] ?? throw self::notFound())
                    : ThreadEntryObjects::fromShared($entry, $subject);
            }

            throw self::notFound();
        });
    }

    /**
     * @return array<string, mixed>|null a SetError, or null when destroyed
     */
    public function destroy(string $username, string $id): ?array
    {
        return $this->attempt(function () use ($username, $id): array {
            $located = $this->reader->locate($username, [$id]);
            if ($located['docs'] !== []) {
                throw new ApiHttpException(403, 'Docs comments cannot be deleted.', 'forbidden');
            }
            foreach ($located['shared'] as $group) {
                return $this->threads->delete($group['subject'], $username, $id);
            }

            throw self::notFound();
        })[1];
    }

    /**
     * The thread refusals by name; the rest as every other JMAP type maps them.
     *
     * @return array<string, mixed>
     */
    public static function setError(ApiHttpException $exception): array
    {
        $type = match ($exception->errorCode()) {
            'subject_moved' => 'wgw:subjectMoved',
            'already_stored' => 'wgw:alreadyStored',
            'thread_full' => 'wgw:threadFull',
            'conflict' => 'wgw:conflict',
            'invalid_emoji', 'too_many_reactions' => 'invalidProperties',
            default => null,
        };
        if ($type === null) {
            return JmapSetErrors::fromApiException($exception);
        }
        $error = ['type' => $type, 'description' => $exception->getMessage()];

        return $type === 'invalidProperties' ? $error + ['properties' => ['toggleReaction']] : $error;
    }

    /**
     * @param  array<string, mixed>  $patch
     * @return array<string, mixed>
     */
    private function updateDoc(string $username, string $path, DocsThreadIndex $row, array $patch): array
    {
        $isRoot = $row->parent_uid === null;
        ThreadEntryInput::only($patch, $isRoot ? ['toggleReaction', ...self::DOCS_ROOT_UPDATE] : []);
        $principal = $this->reader->principal($username);
        $rootId = $isRoot ? (string) $row->uid : (string) $row->parent_uid;
        $thread = null;
        if (array_key_exists('toggleReaction', $patch)) {
            $thread = $this->docs->toggleReaction($principal, $path, $rootId, ThreadEntryInput::emoji($patch));
        }
        $rootPatch = ThreadEntryInput::docPatch(array_intersect_key($patch, array_flip(self::DOCS_ROOT_UPDATE)));
        if ($rootPatch !== [] || array_intersect_key($patch, array_flip(self::DOCS_ROOT_UPDATE)) !== []) {
            $thread = $this->docs->patch($principal, $path, $rootId, $rootPatch);
            $rootId = (string) $thread['id'];
        }
        if ($thread === null) {
            return $this->reader->entries($username, [(string) $row->uid])[(string) $row->uid] ?? throw self::notFound();
        }

        return $this->docEntry($thread, $isRoot ? $rootId : (string) $row->uid);
    }

    /**
     * @param  array<string, mixed>  $thread
     * @return array<string, mixed>
     */
    private function docEntry(array $thread, string $entryId): array
    {
        foreach (ThreadEntryObjects::fromDocsThreads([$thread], (string) $thread['path']) as $entry) {
            if ($entry['id'] === $entryId) {
                return $entry;
            }
        }

        throw self::notFound();
    }

    /**
     * @param  \Closure(): array<string, mixed>  $write
     * @return array{0: array<string, mixed>|null, 1: array<string, mixed>|null}
     */
    private function attempt(\Closure $write): array
    {
        try {
            return [$write(), null];
        } catch (ApiHttpException $exception) {
            return [null, self::setError($exception)];
        }
    }

    private static function notFound(): ApiHttpException
    {
        return new ApiHttpException(404, 'Entry not found.', 'not_found');
    }
}
