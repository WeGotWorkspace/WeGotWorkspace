<?php

declare(strict_types=1);

namespace App\Services\Jmap\FileNodes;

use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;

/**
 * A place in the change feed. A whole state is a sequence: everything up to and including
 * it is known. A page of FileNode/changes can end inside one sequence, because a folder
 * move or copy writes all its nodes under the same one; `$nodeId` is then the last node of
 * `$seq` that was delivered.
 */
final readonly class FileNodeChangeCursor
{
    public function __construct(
        public int $seq,
        public ?string $nodeId = null,
    ) {}

    /** Whether a change of this node at this sequence comes after the cursor. */
    public function isBefore(int $seq, string $nodeId): bool
    {
        return $seq > $this->seq || ($seq === $this->seq && $this->nodeId !== null && strcmp($nodeId, $this->nodeId) > 0);
    }

    /**
     * {@see isBefore()} in SQL.
     *
     * @template TModel of Model
     *
     * @param  Builder<TModel>  $query
     */
    public function after(Builder $query, string $seqColumn, string $nodeColumn): void
    {
        $query->where($seqColumn, '>', $this->seq);
        if ($this->nodeId !== null) {
            $query->orWhere(fn (Builder $same): Builder => $same->where($seqColumn, $this->seq)->where($nodeColumn, '>', $this->nodeId));
        }
    }
}
