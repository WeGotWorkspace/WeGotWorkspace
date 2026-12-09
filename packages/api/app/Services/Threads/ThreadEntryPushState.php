<?php

declare(strict_types=1);

namespace App\Services\Threads;

use App\Models\ThreadIndex;

/**
 * Push state of the `ThreadEntry` type (#2173 chunk C, #2581, docs/architecture/jmap-push.md).
 *
 * Every subject type of the shared thread service (tasks today) says which scopes the user can
 * read now ({@see ThreadSubjectType::readableScopes()}). The state is a hash of `max(modseq)`
 * and the entry count per readable scope, so a comment, reply, edit, reaction or removal in a
 * scope the user can read moves it, and a write in another scope of the same pool, which the
 * user cannot read, never does. One grouped read of `thread_index` on the
 * `(subject_type, subject_scope, modseq)` index per subject type.
 */
final class ThreadEntryPushState
{
    public function __construct(private readonly ThreadSubjectRegistry $registry) {}

    public function stateFor(string $username): string
    {
        $lines = [];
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
                ->selectRaw('subject_scope, MAX(modseq) AS top, COUNT(*) AS total')
                ->get();
            foreach ($rows as $row) {
                $lines[] = $type->type().':'.strlen((string) $row->subject_scope).':'.$row->subject_scope.'='.$row->top.'.'.$row->total;
            }
        }
        sort($lines, SORT_STRING);

        return substr(hash('sha256', implode("\n", $lines)), 0, 16);
    }
}
