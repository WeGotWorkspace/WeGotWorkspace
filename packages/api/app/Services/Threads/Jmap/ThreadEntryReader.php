<?php

declare(strict_types=1);

namespace App\Services\Threads\Jmap;

use App\Exceptions\ApiHttpException;
use App\Models\DocsThreadIndex;
use App\Models\ThreadIndex;
use App\Services\Docs\DocsThreadCollectionUris;
use App\Services\Docs\DocsThreadDocAccess;
use App\Services\Docs\DocsThreadPoolProvisioner;
use App\Services\Docs\DocsThreadRepository;
use App\Services\Jmap\FileNodes\FileNodeAccountSupport;
use App\Services\Threads\ThreadEntryPresenter;
use App\Services\Threads\ThreadRepository;
use App\Services\Threads\ThreadSubject;
use App\Services\Threads\ThreadSubjectRegistry;
use App\Services\Threads\ThreadSubjectType;

/**
 * Reads behind the JMAP `ThreadEntry` methods (#3224): one subject's thread (query and
 * queryChanges) and entries by id (get, and the entry a set touches). Every read checks access
 * the way the subject's own routes did: a Docs file through its Drive share, a shared subject
 * through its type. A subject or entry the caller cannot see is not found.
 */
final class ThreadEntryReader
{
    /** Pages of a subject's changes one queryChanges walks before `tooManyChanges`. */
    private const MAX_CHANGE_PAGES = 30;

    public function __construct(
        private readonly ThreadSubjectRegistry $types,
        private readonly ThreadRepository $threads,
        private readonly ThreadEntryPresenter $presenter,
        private readonly DocsThreadRepository $docs,
        private readonly DocsThreadDocAccess $docAccess,
        private readonly DocsThreadPoolProvisioner $docPools,
        private readonly FileNodeAccountSupport $accounts,
    ) {}

    /**
     * @return array{username: string, role: string}
     */
    public function principal(string $username): array
    {
        return $this->accounts->principalFor($username);
    }

    /**
     * A shared subject the caller can see, else 404.
     *
     * @return array{0: ThreadSubjectType, 1: ThreadSubject}
     */
    public function subject(string $username, string $subjectType, string $subjectId): array
    {
        $type = $this->types->require($subjectType);
        $subject = $type->resolve($username, $subjectId)
            ?? throw new ApiHttpException(404, 'Thread not found.', 'not_found');

        return [$type, $subject];
    }

    /**
     * One subject's whole thread in thread order, its state and whether the caller may post.
     *
     * @return array{entries: list<array<string, mixed>>, state: string, canPost: bool}
     */
    public function thread(string $username, string $subjectType, string $subjectId): array
    {
        if ($subjectType === ThreadEntryObjects::FILE) {
            $principal = $this->principal($username);
            $path = $this->docAccess->requireReadable($subjectId, $principal);

            return [
                'entries' => ThreadEntryObjects::fromDocsThreads($this->docs->list($principal, $path)['list'], $path),
                'state' => $this->docs->changes($principal, $path, null)['newState'],
                'canPost' => $this->docAccess->mayComment($path, $principal),
            ];
        }
        [, $subject] = $this->subject($username, $subjectType, $subjectId);
        $all = $this->threads->listAll($subject);

        return [
            'entries' => array_map(static fn (array $entry): array => ThreadEntryObjects::fromShared($entry, $subject), $all['list']),
            'state' => $all['state'],
            'canPost' => $subject->canPost,
        ];
    }

    /**
     * How many entries {@see thread()} would list, with the same access checks, without
     * reading or presenting them.
     */
    public function threadSize(string $username, string $subjectType, string $subjectId): int
    {
        if ($subjectType === ThreadEntryObjects::FILE) {
            return $this->docs->messageCount($this->principal($username), $subjectId);
        }
        [, $subject] = $this->subject($username, $subjectType, $subjectId);

        return $this->threads->countAll($subject);
    }

    /**
     * Entry ids changed in one subject's thread since `$since`, walking every page.
     *
     * @return array{newState: string, changed: list<string>, destroyed: list<string>}
     */
    public function threadChanges(string $username, string $subjectType, string $subjectId, string $since): array
    {
        $changed = [];
        $destroyed = [];
        $state = $since;
        for ($page = 0; $page < self::MAX_CHANGE_PAGES; $page++) {
            if ($subjectType === ThreadEntryObjects::FILE) {
                $delta = $this->docs->changes($this->principal($username), $subjectId, $state);
                array_push($changed, ...$delta['created'], ...$delta['updated']);
                array_push($destroyed, ...$delta['destroyed']);
            } else {
                [, $subject] = $this->subject($username, $subjectType, $subjectId);
                $delta = $this->threads->changes($subject, $state);
                array_push($changed, ...$delta['changed']);
                array_push($destroyed, ...$delta['removed']);
            }
            $state = $delta['newState'];
            if (! $delta['hasMoreChanges']) {
                $changed = array_values(array_unique($changed));

                return [
                    'newState' => $state,
                    'changed' => $changed,
                    'destroyed' => array_values(array_diff(array_unique($destroyed), $changed)),
                ];
            }
        }

        throw new ApiHttpException(400, 'Too many changes; query the thread again.', 'tooManyChanges');
    }

    /**
     * Where each id lives, for ids the caller can see; the rest are left out.
     *
     * @param  list<string>  $ids
     * @return array{docs: array<string, array<string, DocsThreadIndex>>, shared: list<array{type: ThreadSubjectType, subject: ThreadSubject, rows: list<ThreadIndex>}>}
     */
    public function locate(string $username, array $ids): array
    {
        $docs = [];
        $found = [];
        $docRows = $ids === [] ? [] : DocsThreadIndex::query()->whereIn('uid', $ids)->get()->all();
        if ($docRows !== []) {
            $principal = $this->principal($username);
            $readable = [];
            foreach ($docRows as $row) {
                $path = (string) $row->doc_path;
                $readable[$path] ??= $this->readableDocPool($path, $principal);
                if ($readable[$path] === (int) $row->calendarid) {
                    $docs[$path][(string) $row->uid] = $row;
                }
                $found[(string) $row->uid] = true;
            }
        }

        $rest = array_values(array_filter($ids, static fn (string $id): bool => ! isset($found[$id])));
        $groups = [];
        foreach ($rest === [] ? [] : ThreadIndex::query()->whereIn('uid', $rest)->get() as $row) {
            $groups[$row->subject_type."\0".$row->subject_key][] = $row;
        }
        $shared = [];
        foreach ($groups as $rows) {
            $first = $rows[0];
            $type = $this->types->find($first->subject_type);
            $separator = strpos($first->subject_key, ':');
            if ($type === null || $separator === false) {
                continue;
            }
            $subject = $type->resolveByKey($username, substr($first->subject_key, 0, $separator), substr($first->subject_key, $separator + 1));
            // Rule 4: only entries under the subject's current key.
            if ($subject !== null && $subject->key() === $first->subject_key) {
                $shared[] = ['type' => $type, 'subject' => $subject, 'rows' => $rows];
            }
        }

        return ['docs' => $docs, 'shared' => $shared];
    }

    /**
     * The entries with these ids that the caller can see, keyed by id.
     *
     * @param  list<string>  $ids
     * @return array<string, array<string, mixed>>
     */
    public function entries(string $username, array $ids): array
    {
        $located = $this->locate($username, $ids);
        $out = [];
        foreach (array_keys($located['docs']) as $path) {
            $principal = $this->principal($username);
            foreach (ThreadEntryObjects::fromDocsThreads($this->docs->list($principal, $path)['list'], $path) as $entry) {
                if (isset($located['docs'][$path][$entry['id']])) {
                    $out[$entry['id']] = $entry;
                }
            }
        }
        foreach ($located['shared'] as $group) {
            foreach ($this->presenter->present($group['rows']) as $entry) {
                $out[(string) $entry['id']] = ThreadEntryObjects::fromShared($entry, $group['subject']);
            }
        }

        return $out;
    }

    /**
     * The calendarid of the pool that holds a readable document's threads, or 0.
     *
     * @param  array{username: string, role: string}  $principal
     */
    private function readableDocPool(string $path, array $principal): int
    {
        try {
            $path = $this->docAccess->requireReadable($path, $principal);
            $pool = $this->docPools->findPool(DocsThreadCollectionUris::ownerPrincipalUri($path));
        } catch (ApiHttpException) {
            return 0;
        }

        return $pool === null ? 0 : (int) $pool->calendarid;
    }
}
