<?php

declare(strict_types=1);

namespace App\Services\Versions;

use Illuminate\Contracts\Cache\Lock;
use Illuminate\Contracts\Cache\LockTimeoutException;
use Illuminate\Support\Facades\Cache;

/**
 * One lock per document identity, `versions:<documentId>` (spec § Locking).
 *
 * Reentrant within one lock scope: `Cache::lock` is not, so this keeps the
 * ids the current scope holds. Taking a held id is a no-op; the outermost
 * `with` releases the cache locks in a `finally` and empties the set. Several
 * ids are taken in sorted order.
 *
 * The deferred step (deltas, thinning) for a document is queued only once the
 * outermost scope has exited, through `$afterScope`; it opens its own scope.
 *
 * A scoped container binding: reset per request and per queued job, so a
 * long-lived worker never carries a held set into the next request.
 */
final class VersionLocks
{
    public const TTL_SECONDS = 120;

    public const WAIT_SECONDS = 10;

    /** @var array<string, Lock> */
    private array $held = [];

    private int $depth = 0;

    /** @var array<string, true> documents whose deferred step runs after the outermost scope */
    private array $deferred = [];

    /** @var (\Closure(string): void)|null */
    private ?\Closure $afterScope = null;

    public function __construct(private readonly int $waitSeconds = self::WAIT_SECONDS) {}

    /** @param  \Closure(string): void  $afterScope */
    public function onScopeExit(\Closure $afterScope): void
    {
        $this->afterScope = $afterScope;
    }

    /**
     * @template T
     *
     * @param  list<string>  $documentIds
     * @param  callable(): T  $fn
     * @return T
     *
     * @throws LockTimeoutException
     */
    public function with(array $documentIds, callable $fn): mixed
    {
        $ids = array_values(array_unique(array_filter($documentIds, static fn (string $id): bool => $id !== '')));
        sort($ids, SORT_STRING);
        $this->depth++;
        try {
            foreach ($ids as $id) {
                if (isset($this->held[$id])) {
                    continue;
                }
                $lock = Cache::lock(self::key($id), self::TTL_SECONDS);
                $lock->block($this->waitSeconds);
                $this->held[$id] = $lock;
            }

            return $fn();
        } finally {
            // A nested scope that took new ids keeps them until the outermost exit.
            $this->depth--;
            if ($this->depth === 0) {
                foreach ($this->held as $lock) {
                    $lock->release();
                }
                $this->held = [];
                $this->flushDeferred();
            }
        }
    }

    public function holds(string $documentId): bool
    {
        return isset($this->held[$documentId]);
    }

    /** @return list<string> */
    public function heldIds(): array
    {
        return array_keys($this->held);
    }

    /** Queues the document's deferred step for when the outermost scope exits. */
    public function deferFor(string $documentId): void
    {
        $this->deferred[$documentId] = true;
        if ($this->depth === 0) {
            $this->flushDeferred();
        }
    }

    public static function key(string $documentId): string
    {
        return 'versions:'.$documentId;
    }

    private function flushDeferred(): void
    {
        $ids = array_keys($this->deferred);
        $this->deferred = [];
        $afterScope = $this->afterScope;
        if ($afterScope === null) {
            return;
        }
        foreach ($ids as $id) {
            $afterScope((string) $id);
        }
    }
}
