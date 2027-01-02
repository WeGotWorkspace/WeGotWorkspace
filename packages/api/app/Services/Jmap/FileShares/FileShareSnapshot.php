<?php

declare(strict_types=1);

namespace App\Services\Jmap\FileShares;

/**
 * One FileShare state: the digest a client holds, and the version of every share it covers.
 */
final readonly class FileShareSnapshot
{
    /**
     * @param  array<string, string>  $versions  share id => version, sorted by id
     */
    public function __construct(
        public string $state,
        public array $versions,
    ) {}
}
