<?php

declare(strict_types=1);

namespace Tests\Feature\Versions;

use App\Services\Versions\VersionLocks;
use App\Services\Versions\VersionMaintenance;
use Illuminate\Contracts\Cache\LockTimeoutException;
use Illuminate\Support\Facades\Cache;
use Tests\TestCase;

/** spec § Locking (Epic #2399). */
final class VersionLocksTest extends TestCase
{
    public function test_a_held_id_is_reentrant_and_released_at_the_outermost_exit(): void
    {
        $locks = new VersionLocks(waitSeconds: 0);

        $inner = $locks->with(['b', 'a'], fn (): array => $locks->with(['a', 'c'], fn (): array => $locks->heldIds()));

        $this->assertSame(['a', 'b', 'c'], $inner);
        $this->assertSame([], $locks->heldIds());
        $this->assertTrue(Cache::lock(VersionLocks::key('a'), 1)->get(), 'the cache lock is free again');
    }

    public function test_the_deferred_step_runs_only_after_the_outermost_scope_with_nothing_held(): void
    {
        $locks = new VersionLocks(waitSeconds: 0);
        $seen = [];
        $locks->onScopeExit(function (string $id) use ($locks, &$seen): void {
            $seen[] = [$id, $locks->heldIds()];
        });

        $locks->with(['doc'], function () use ($locks, &$seen): void {
            $locks->with(['doc'], fn () => $locks->deferFor('doc'));
            $this->assertSame([], $seen, 'not inside a nested scope either');
        });

        $this->assertSame([['doc', []]], $seen);
    }

    public function test_a_write_waits_for_a_document_another_scope_holds(): void
    {
        $other = Cache::lock(VersionLocks::key('doc'), 60);
        $this->assertTrue($other->get());
        $locks = new VersionLocks(waitSeconds: 1);
        $ran = false;

        try {
            $locks->with(['doc'], function () use (&$ran): void {
                $ran = true;
            });
            $this->fail('The second holder must not get the lock.');
        } catch (LockTimeoutException) {
        }

        $this->assertFalse($ran);
        $this->assertSame([], $locks->heldIds());
        $other->release();
        $locks->with(['doc'], function () use (&$ran): void {
            $ran = true;
        });
        $this->assertTrue($ran);
    }

    public function test_the_lock_is_released_when_the_scope_throws(): void
    {
        $locks = new VersionLocks(waitSeconds: 0);

        try {
            $locks->with(['doc'], fn () => throw new \RuntimeException('write failed'));
        } catch (\RuntimeException) {
        }

        $this->assertSame([], $locks->heldIds());
        $this->assertTrue(Cache::lock(VersionLocks::key('doc'), 1)->get());
    }

    public function test_the_maintenance_step_refuses_to_start_inside_a_lock_scope(): void
    {
        $locks = app(VersionLocks::class);

        $this->expectException(\LogicException::class);
        $locks->with(['a'], fn () => app(VersionMaintenance::class)->run('b'));
    }
}
