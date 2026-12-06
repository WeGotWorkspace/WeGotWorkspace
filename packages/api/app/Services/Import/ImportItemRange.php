<?php

declare(strict_types=1);

namespace App\Services\Import;

/**
 * Where one item sits in the uploaded blob.
 */
final class ImportItemRange
{
    public function __construct(
        public readonly int $offset,
        public readonly int $length,
    ) {}
}
