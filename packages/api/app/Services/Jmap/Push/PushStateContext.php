<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push;

use App\Models\CalendarInstance;
use App\Services\Calendars\CollectionKind;
use App\Services\Jmap\FileNodes\FileNodeAccountSupport;
use Illuminate\Database\Eloquent\Collection;

/**
 * The reads the sources of one request share, so that a source costs only what is its own:
 * one CalDAV read for every CalDAV kind (#2243), one read of the user's Drive roots for
 * `FileNode` and `DocThread`. Built per request by {@see JmapPushStateResolver::resolve()}.
 */
final class PushStateContext
{
    /** @var array{roots: list<string>, accountRoots: list<string>, grantPairs: string}|null */
    private ?array $roots = null;

    /**
     * @param  array<string, Collection<int, CalendarInstance>>  $calDav  keyed by the kind's value
     */
    public function __construct(
        public readonly string $username,
        private readonly array $calDav,
        private readonly FileNodeAccountSupport $fileAccounts,
    ) {}

    /**
     * @return iterable<CalendarInstance>
     */
    public function instances(CollectionKind $kind): iterable
    {
        return $this->calDav[$kind->value] ?? [];
    }

    /**
     * @return array{roots: list<string>, accountRoots: list<string>, grantPairs: string}
     */
    public function fileRoots(): array
    {
        return $this->roots ??= $this->fileAccounts->rootsAndGrantPairs($this->username);
    }
}
