<?php

declare(strict_types=1);

namespace App\Services\AppleArchive;

/**
 * One mapper step: the items it produced, where the next step starts (null =
 * source finished) and the counters it moved. Counter keys are dotted names
 * such as `failed.too_large` or `photos.reduced`; the caller sums them.
 */
final class MapperBatch
{
    /**
     * @param  list<MappedItem>  $items
     * @param  array<string, int>  $counters
     */
    public function __construct(
        public readonly array $items,
        public readonly ?string $nextCursor,
        public readonly array $counters = [],
    ) {}
}
