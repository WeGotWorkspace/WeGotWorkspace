<?php

declare(strict_types=1);

namespace App\Services\Collab\Log;

/** Where a collab document's log stands (#2446). A document without a row is `e0` at seq 0. */
final class CollabLogPosition
{
    public const GENESIS = 'e0';

    public function __construct(
        public readonly string $epoch = self::GENESIS,
        public readonly ?string $parent = null,
        public readonly int $lastSeq = 0,
        public readonly ?int $compactedBytes = null,
    ) {}

    /** The document tag: `"<base sha1>.<epoch>.<lastSeq>"`. An absent base is `-`. */
    public function documentTag(?string $baseBytes): string
    {
        $base = $baseBytes === null || $baseBytes === '' ? '-' : sha1($baseBytes);

        return '"'.$base.'.'.$this->epoch.'.'.$this->lastSeq.'"';
    }
}
