<?php

declare(strict_types=1);

namespace App\Services\Notify\Sources;

use App\Models\ThreadIndex;
use App\Services\Notify\NotificationSource;
use App\Services\Tasks\Conversion\IcsJmapTaskConverter;
use App\Services\Tasks\TaskLocator;
use App\Services\Tasks\Threads\TaskThreadSubject;
use App\Services\Threads\ThreadAuthorNames;
use App\Services\Threads\ThreadEntryStore;
use App\Services\Threads\ThreadNotifier;

/**
 * tasks.mentioned from the task and its comment (#3034, chunk B4). A row
 * keeps the task id, the comment's entry id and its author's username; the
 * task's title, the author's name and the comment's opening words are read
 * when the row is shown.
 *
 * The reader must still reach the task ({@see TaskLocator::findMany}, one
 * batch for the inbox); otherwise the row resolves to nothing. The comment
 * counts only while it is the stored author's entry in this task's thread;
 * an edited comment shows its new text, a deleted one none.
 */
final class TaskMentionNotificationSource implements NotificationSource
{
    /** What a mention row keeps: ids, the username, the scope. */
    private const REFERENCES = ['actorUsername', 'entryId', 'groupSlug', 'projectId', 'subjectId'];

    /** Copied text that rows written before chunk B4 carry. */
    private const TEXT_KEYS = ['actor', 'snippet', 'summary'];

    public function __construct(
        private readonly TaskLocator $locator,
        private readonly IcsJmapTaskConverter $converter,
        private readonly ThreadEntryStore $store,
    ) {}

    public function kinds(): array
    {
        return ['tasks.mentioned'];
    }

    public function handles(array $data): bool
    {
        foreach (self::TEXT_KEYS as $key) {
            if (array_key_exists($key, $data)) {
                return false;
            }
        }

        return is_string($data['subjectId'] ?? null) && $data['subjectId'] !== '';
    }

    public function references(array $facts): array
    {
        return array_intersect_key($facts, array_flip(self::REFERENCES));
    }

    public function resolve(string $reader, array $rows): array
    {
        $taskIds = [];
        $entryIds = [];
        $actors = [];
        foreach ($rows as $row) {
            $data = is_array($row->data) ? $row->data : [];
            $taskIds[] = (string) $data['subjectId'];
            $actors[] = (string) ($data['actorUsername'] ?? '');
            if (is_string($data['entryId'] ?? null) && $data['entryId'] !== '') {
                $entryIds[] = strtoupper($data['entryId']);
            }
        }
        $tasks = $this->locator->findMany($reader, array_values(array_unique($taskIds)));
        $names = ThreadAuthorNames::lookup(array_values(array_unique(array_filter($actors))));
        $bodies = $this->bodies(array_values(array_unique($entryIds)));

        $titles = [];
        $out = [];
        foreach ($rows as $row) {
            $data = is_array($row->data) ? $row->data : [];
            $taskId = (string) $data['subjectId'];
            $found = $tasks[$taskId] ?? null;
            $task = $found === null ? null : ($titles[$taskId] ??= $this->task($found['object']->calendardata, (string) $found['object']->uri, $found['vtodoUid']));
            if ($task === null) {
                $out[(string) $row->id] = null;

                continue;
            }
            $actor = (string) ($data['actorUsername'] ?? '');
            $entry = $bodies[strtoupper((string) ($data['entryId'] ?? ''))] ?? null;
            // The thread belongs to the list (calendarid:uid): after a move the
            // old comment stays in the old list's thread, not this task's.
            $threadKey = (int) $found['object']->calendarid.':'.TaskThreadSubject::localKey($task['uid']);
            $ours = $entry !== null && $entry['author'] === $actor && $entry['key'] === $threadKey;
            $snippet = $ours ? mb_substr(trim($entry['body']), 0, ThreadNotifier::SNIPPET_MAX) : '';
            $out[(string) $row->id] = [
                ...$data,
                'actor' => $actor === '' ? 'Someone' : ($names[$actor] ?? $actor),
                'summary' => $task['title'],
                'snippet' => $snippet === '' ? null : $snippet,
            ];
        }

        return $out;
    }

    /**
     * Each entry's author, thread key and body (empty once deleted):
     * one query for the index, one per thread pool for the bodies.
     *
     * @param  list<string>  $entryIds
     * @return array<string, array{author: string, key: string, body: string}>
     */
    private function bodies(array $entryIds): array
    {
        if ($entryIds === []) {
            return [];
        }
        $rows = array_values(ThreadIndex::query()
            ->where('subject_type', TaskThreadSubject::TYPE)
            ->whereIn('uid', $entryIds)
            ->get()
            ->all());
        $raw = $this->store->rawForRows($rows);
        $journal = $this->store->journal();
        $out = [];
        foreach ($rows as $row) {
            $body = '';
            $ics = $raw[(string) $row->uid] ?? null;
            if (is_string($ics)) {
                try {
                    [, $entry] = $journal->read($ics);
                    // A deleted comment shows no words, as ThreadEntryPresenter decides it.
                    $body = ! $journal->isTombstoned($entry) && isset($entry->DESCRIPTION) ? (string) $entry->DESCRIPTION : '';
                } catch (\Throwable) {
                    $body = '';
                }
            }
            $out[(string) $row->uid] = [
                'author' => (string) $row->author,
                'key' => (string) $row->subject_key,
                'body' => $body,
            ];
        }

        return $out;
    }

    /**
     * The task's title and VTODO UID, or null when the object holds no such task.
     *
     * @return array{title: string, uid: string}|null
     */
    private function task(mixed $calendarData, string $uri, ?string $vtodoUid): ?array
    {
        $raw = is_string($calendarData) ? $calendarData : (string) $calendarData;
        $task = $raw === '' ? null : $this->converter->taskFromIcsComponent($raw, $uri, '', $vtodoUid);
        if ($task === null) {
            return null;
        }

        return ['title' => trim((string) ($task['title'] ?? '')), 'uid' => (string) ($task['uid'] ?? '')];
    }
}
