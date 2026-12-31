<?php

declare(strict_types=1);

namespace App\Services\Threads\Jmap;

use App\Exceptions\ApiHttpException;
use App\Models\CalendarChange;
use App\Models\CalendarInstance;
use App\Models\DocsThreadIndex;
use App\Models\ThreadIndex;
use App\Services\Calendars\CollectionKind;
use App\Services\Docs\DocsThreadCollectionUris;
use App\Services\Jmap\FileNodes\FileNodeAccountSupport;
use App\Services\Jmap\JmapAccountStateCodec;
use App\Services\Jmap\JmapRequestContext;
use App\Services\Threads\ThreadSubjectRegistry;

/**
 * The account state of the JMAP `ThreadEntry` type (#3224), and ThreadEntry/changes over it.
 * The `ThreadEntry` push type carries the same state, so a ring means "call /changes".
 *
 * The state composes one token per place the user can read threads in
 * ({@see JmapAccountStateCodec}):
 *
 * - `<type>.<digest of scope>`: a scope of a shared subject type (a task list) the user can
 *   read; the token is the newest `thread_index.modseq` there.
 * - `doc.<digest of owner>`: a Docs thread pool behind a whole owner root (the user's own tree
 *   or a member Team); the token is the pool's sync token.
 * - `docshare.<digest of root>`: a share root deeper in someone else's tree. Its token is the
 *   newest change to the threads on documents under it, so a comment on another document of
 *   that owner, which the user cannot read, never moves it.
 *
 * A place that appears replays its entries as `created`; a place the user can no longer read
 * drops out without `destroyed` ids (the client clears a subject it loses on its next query).
 *
 * Walking the places is the expensive part, and one JMAP batch asks for it several times
 * (query + get, set + query + get). The places are remembered per username for the length of
 * one batch ({@see JmapRequestContext::remember()}); the dispatcher forgets them around every
 * call that may write. ThreadEntry/set reads them afresh for its `newState` ({@see freshState()}), and
 * the reads after it in the batch share that value.
 */
final class ThreadEntryAccountState
{
    public const DEFAULT_MAX_CHANGES = 200;

    /** Uris per IN list when reading a share root's change rows. */
    private const URI_CHUNK = 500;

    private const REMEMBER_KEY = 'threads.places:';

    public function __construct(
        private readonly ThreadSubjectRegistry $registry,
        private readonly FileNodeAccountSupport $fileAccounts,
        private readonly JmapRequestContext $context,
    ) {}

    /**
     * The state read afresh after a write (ThreadEntry/set `newState`), kept for the reads after
     * that write in the same batch. Thread writes move no Drive roots or task-list grants, so
     * nothing else the write did can make it stale.
     */
    public function freshState(string $username): string
    {
        $this->context->forget(self::REMEMBER_KEY.$username);
        $state = $this->state($username);
        $this->context->keepAfterWrite(self::REMEMBER_KEY.$username);

        return $state;
    }

    /**
     * @param  list<string>|null  $fileRoots  the user's Drive roots when the caller has them already
     */
    public function state(string $username, ?array $fileRoots = null): string
    {
        return JmapAccountStateCodec::compose(array_map(
            static fn (array $place): string => $place['token'],
            $this->places($username, $fileRoots),
        ));
    }

    /**
     * @return array{oldState: string, newState: string, hasMoreChanges: bool, created: list<string>, updated: list<string>, destroyed: list<string>}
     */
    public function changes(string $username, string $sinceState, ?int $maxChanges): array
    {
        $since = JmapAccountStateCodec::decompose($sinceState);
        if ($since === null) {
            throw new ApiHttpException(400, 'Sync state is invalid or expired.', 'cannotCalculateChanges');
        }
        $budget = $maxChanges === null ? self::DEFAULT_MAX_CHANGES : min($maxChanges, self::DEFAULT_MAX_CHANGES);
        $places = $this->places($username);

        $newState = [];
        $out = ['created' => [], 'updated' => [], 'destroyed' => []];
        $more = false;
        foreach ($places as $key => $place) {
            $old = $since[$key] ?? null;
            if ($old === $place['token']) {
                $newState[$key] = $old;

                continue;
            }
            if ($more || $budget <= 0) {
                $more = true;
                if ($old !== null) {
                    $newState[$key] = $old;
                }

                continue;
            }
            $delta = $place['kind'] === 'shared'
                ? $this->sharedDelta($place, (int) ($old ?? 0), $budget, $old === null)
                : $this->docsDelta($place, (int) ($old ?? 0), $budget, $old === null);
            foreach (['created', 'updated', 'destroyed'] as $bucket) {
                array_push($out[$bucket], ...$delta[$bucket]);
                $budget -= count($delta[$bucket]);
            }
            $newState[$key] = $delta['more'] ? $delta['token'] : $place['token'];
            $more = $delta['more'];
        }

        $created = array_values(array_unique($out['created']));
        $updated = array_values(array_diff(array_unique($out['updated']), $created));
        $destroyed = array_values(array_diff(array_unique($out['destroyed']), $created, $updated));

        return [
            'oldState' => $sinceState,
            'newState' => JmapAccountStateCodec::compose($newState),
            'hasMoreChanges' => $more,
            'created' => $created,
            'updated' => $updated,
            'destroyed' => $destroyed,
        ];
    }

    /**
     * Every place the user can read threads in, keyed as in the state; remembered for the batch
     * unless the caller brings its own roots (push, which runs outside a batch).
     *
     * @param  list<string>|null  $fileRoots
     * @return array<string, array{kind: string, token: string, type: string, scope: string, calendarId: int, root: string|null}>
     */
    private function places(string $username, ?array $fileRoots = null): array
    {
        if ($fileRoots !== null) {
            return $this->sharedPlaces($username) + $this->docsPlaces($fileRoots);
        }

        return $this->context->remember(
            self::REMEMBER_KEY.$username,
            fn (): array => $this->sharedPlaces($username) + $this->docsPlaces($this->fileAccounts->rootsAndGrantPairs($username)['roots']),
        );
    }

    /** @return array<string, array{kind: string, token: string, type: string, scope: string, calendarId: int, root: string|null}> */
    private function sharedPlaces(string $username): array
    {
        $places = [];
        foreach ($this->registry->all() as $type) {
            $scopes = array_values(array_unique(array_map('strval', $type->readableScopes($username))));
            if ($scopes === []) {
                continue;
            }
            $rows = ThreadIndex::query()
                ->where('subject_type', $type->type())
                ->whereIn('subject_scope', $scopes)
                ->groupBy('subject_scope')
                ->toBase()
                ->selectRaw('subject_scope, MAX(modseq) AS top')
                ->get();
            foreach ($rows as $row) {
                $scope = (string) $row->subject_scope;
                $places[$type->type().'.'.self::digest($scope)] = [
                    'kind' => 'shared',
                    'token' => (string) (int) $row->top,
                    'type' => $type->type(),
                    'scope' => $scope,
                    'calendarId' => 0,
                    'root' => null,
                ];
            }
        }

        return $places;
    }

    /**
     * @param  list<string>  $roots  storage keys, as {@see FileNodeAccountSupport::rootsAndGrantPairs()} returns them
     * @return array<string, array{kind: string, token: string, type: string, scope: string, calendarId: int, root: string|null}>
     */
    private function docsPlaces(array $roots): array
    {
        $wholeOwners = [];
        $shareRoots = [];
        foreach ($roots as $root) {
            $root = trim((string) $root, '/');
            try {
                $owner = DocsThreadCollectionUris::ownerPrincipalUri('/'.$root);
            } catch (ApiHttpException) {
                continue; // Not under users/ or groups/: holds no threads.
            }
            if (substr_count($root, '/') === 1) {
                $wholeOwners[$owner] = true;
            } else {
                $shareRoots['/'.$root] = $owner;
            }
        }
        $owners = array_keys($wholeOwners + array_fill_keys(array_values($shareRoots), true));
        if ($owners === []) {
            return [];
        }
        $pools = [];
        $instances = CalendarInstance::query()
            ->whereIn('principaluri', $owners)
            ->where('uri', DocsThreadCollectionUris::POOL_URI)
            ->whereHas('calendar', fn ($query) => $query->ofKind(CollectionKind::DocsThreadPool))
            ->with('calendar')
            ->get();
        foreach ($instances as $instance) {
            $pools[(string) $instance->principaluri] = [(int) $instance->calendarid, (int) ($instance->calendar->synctoken ?? 1)];
        }

        $places = [];
        foreach (array_keys($wholeOwners) as $owner) {
            if (isset($pools[$owner])) {
                $places['doc.'.self::digest($owner)] = ['kind' => 'docs', 'token' => (string) $pools[$owner][1], 'type' => '', 'scope' => '', 'calendarId' => $pools[$owner][0], 'root' => null];
            }
        }
        foreach ($shareRoots as $root => $owner) {
            if (isset($wholeOwners[$owner]) || ! isset($pools[$owner])) {
                continue;
            }
            $uris = array_map(static fn (string $uid): string => $uid.'.ics', $this->uidsUnder($pools[$owner][0], $root));
            $top = 0;
            foreach (array_chunk($uris, self::URI_CHUNK) as $chunk) {
                $top = max($top, (int) CalendarChange::query()->where('calendarid', $pools[$owner][0])->whereIn('uri', $chunk)->max('synctoken'));
            }
            $places['docshare.'.self::digest($root)] = ['kind' => 'docs', 'token' => (string) ($top === 0 ? 0 : $top + 1), 'type' => '', 'scope' => '', 'calendarId' => $pools[$owner][0], 'root' => $root];
        }

        return $places;
    }

    /**
     * @param  array{kind: string, token: string, type: string, scope: string, calendarId: int, root: string|null}  $place
     * @return array{created: list<string>, updated: list<string>, destroyed: list<string>, more: bool, token: string}
     */
    private function sharedDelta(array $place, int $old, int $budget, bool $appeared): array
    {
        $rows = ThreadIndex::query()
            ->where('subject_type', (string) $place['type'])
            ->where('subject_scope', (string) $place['scope'])
            ->where('modseq', '>', $old)
            ->orderBy('modseq')
            ->orderBy('uid')
            ->limit($budget + 1)
            ->get(['uid', 'modseq'])
            ->all();
        $more = count($rows) > $budget;
        $rows = array_slice($rows, 0, $budget);
        $ids = array_map(static fn (ThreadIndex $row): string => $row->uid, $rows);
        $last = $rows === [] ? $old : (int) $rows[count($rows) - 1]->modseq;

        // An entry's first and later writes look alike in the index; ids the client may not
        // know yet arrive as `updated`, which RFC 8620 clients fetch like `created`.
        return [
            'created' => $appeared ? $ids : [],
            'updated' => $appeared ? [] : $ids,
            'destroyed' => [],
            'more' => $more,
            'token' => (string) $last,
        ];
    }

    /**
     * Change rows of a Docs pool from `$old`, the last write per uri winning; for a share root
     * only the threads on documents under it (and threads that left the pool).
     *
     * @param  array{kind: string, token: string, type: string, scope: string, calendarId: int, root: string|null}  $place
     * @return array{created: list<string>, updated: list<string>, destroyed: list<string>, more: bool, token: string}
     */
    private function docsDelta(array $place, int $old, int $budget, bool $appeared): array
    {
        $calendarId = (int) $place['calendarId'];
        $rows = CalendarChange::query()
            ->where('calendarid', $calendarId)
            ->where('synctoken', '>=', $old)
            ->orderBy('synctoken')
            ->orderBy('id')
            ->limit($budget + 1)
            ->get(['uri', 'operation', 'synctoken'])
            ->all();
        $more = count($rows) > $budget;
        $rows = array_slice($rows, 0, $budget);

        $last = [];
        $token = $old;
        foreach ($rows as $row) {
            $uid = str_ends_with((string) $row->uri, '.ics') ? substr((string) $row->uri, 0, -4) : (string) $row->uri;
            unset($last[$uid]);
            $last[$uid] = (int) $row->operation;
            $token = max($token, (int) $row->synctoken + 1);
        }
        $root = $place['root'];
        $under = $root === null ? null : array_fill_keys($this->uidsUnder($calendarId, $root, array_keys($last)), true);
        $inPool = $root === null ? [] : array_fill_keys(DocsThreadIndex::query()->where('calendarid', $calendarId)->whereIn('uid', array_keys($last))->pluck('uid')->map('strval')->all(), true);

        $out = ['created' => [], 'updated' => [], 'destroyed' => []];
        foreach ($last as $uid => $operation) {
            $uid = (string) $uid;
            if ($operation === 3) {
                // A share user hears of a removal only for a thread no longer in this pool.
                if ($under === null || ! isset($inPool[$uid])) {
                    $out['destroyed'][] = $uid;
                }

                continue;
            }
            if ($under !== null && ! isset($under[$uid])) {
                continue;
            }
            $out[$operation === 1 || $appeared ? 'created' : 'updated'][] = $uid;
        }

        return $out + ['more' => $more, 'token' => (string) $token];
    }

    /**
     * Uids of the threads on documents at or under `$root` in one pool, optionally among `$uids`.
     *
     * @param  list<string>|null  $uids
     * @return list<string>
     */
    private function uidsUnder(int $calendarId, string $root, ?array $uids = null): array
    {
        if ($uids === []) {
            return [];
        }
        $prefix = $root.'/';
        $query = DocsThreadIndex::query()
            ->where('calendarid', $calendarId)
            ->where(static fn ($q) => $q->where('doc_path', $root)->orWhere('doc_path', 'like', $prefix.'%'));
        if ($uids !== null) {
            $query->whereIn('uid', $uids);
        }
        $out = [];
        foreach ($query->get(['uid', 'doc_path']) as $row) {
            $path = (string) $row->doc_path;
            // LIKE ignores case and reads `_` and `%` as wildcards; only exact paths count.
            if ($path === $root || str_starts_with($path, $prefix)) {
                $out[] = (string) $row->uid;
            }
        }

        return $out;
    }

    private static function digest(string $value): string
    {
        return substr(hash('sha256', $value), 0, 16);
    }
}
