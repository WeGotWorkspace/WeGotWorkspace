<?php

declare(strict_types=1);

namespace App\Services\AppleArchive;

/**
 * One database inside an extracted archive (an account of a Contacts archive,
 * or the single database of a Calendar archive).
 */
final class AppleSource
{
    public function __construct(
        public readonly string $id,
        public readonly string $databasePath,
        public readonly string $supportDir,
    ) {}
}
