<?php

declare(strict_types=1);

namespace App\Services\Jmap;

/**
 * Per-request JMAP context: the `using` list of the batch being dispatched.
 * Methods read it for per-request gates (the FileNode version-check
 * capability) — capabilities only take effect when listed in `using`.
 *
 * It also remembers per-account reads every method call repeats (visible
 * roots, member grants, the change sequence) for the length of one batch
 * (#2063). The dispatcher forgets them before and after every call that may write, and
 * outside a batch nothing is remembered. A write may vouch for a value it read after its own
 * writes ({@see keepAfterWrite()}); the forget after that call keeps it.
 */
final class JmapRequestContext
{
    /** @var list<string> */
    private array $using = [];

    /** @var array<string, mixed> */
    private array $remembered = [];

    /** @var array<string, true> */
    private array $kept = [];

    private bool $inBatch = false;

    /**
     * Starts a batch: sets its `using` list and an empty memory.
     *
     * @param  list<string>  $using
     */
    public function setUsing(array $using): void
    {
        $this->using = array_values(array_filter($using, 'is_string'));
        $this->remembered = [];
        $this->kept = [];
        $this->inBatch = true;
    }

    public function endBatch(): void
    {
        $this->remembered = [];
        $this->kept = [];
        $this->inBatch = false;
    }

    /**
     * `$compute()` once per batch for `$key`; outside a batch, every time.
     *
     * @template T
     *
     * @param  callable(): T  $compute
     * @return T
     */
    public function remember(string $key, callable $compute): mixed
    {
        if (! $this->inBatch) {
            return $compute();
        }
        if (! array_key_exists($key, $this->remembered)) {
            $this->remembered[$key] = $compute();
        }

        return $this->remembered[$key];
    }

    /**
     * Forgets one remembered read, or all of them when `$key` is null. Forgetting all keeps the
     * reads a write vouched for ({@see keepAfterWrite()}), once.
     */
    public function forget(?string $key = null): void
    {
        if ($key === null) {
            $this->remembered = array_intersect_key($this->remembered, $this->kept);
            $this->kept = [];
        } else {
            unset($this->remembered[$key], $this->kept[$key]);
        }
    }

    /**
     * Called by a write for a value it remembered after its last write (a `newState`), so the
     * reads after it in the batch share that value. Only for a value the write's own effects
     * cannot change afterwards.
     */
    public function keepAfterWrite(string $key): void
    {
        if ($this->inBatch && array_key_exists($key, $this->remembered)) {
            $this->kept[$key] = true;
        }
    }

    public function uses(string $capability): bool
    {
        return in_array($capability, $this->using, true);
    }
}
