<?php

declare(strict_types=1);

namespace App\Services\Calendars\Availability;

use App\Support\Cache\ExpiredCacheEntryPruner;

/**
 * Laravel's file store deletes an expired entry only when that same key is
 * read again, and a week entry under an old fingerprint never is. This sweep
 * deletes every expired file in the `availability` store and keeps live ones.
 */
final class AvailabilityCachePruner
{
    public function __construct(private readonly ExpiredCacheEntryPruner $pruner) {}

    /**
     * @return array{deleted: int, kept: int}
     */
    public function prune(): array
    {
        return $this->pruner->prune(AvailabilityWeekCache::STORE);
    }
}
