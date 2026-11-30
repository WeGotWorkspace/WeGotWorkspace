<?php

declare(strict_types=1);

namespace App\Services\Versions;

/**
 * How a file's content changed (Epic #2399, spec § Technical constraints).
 * Every caller of `recordContentWrite` / `recordCreate` names one, so a write
 * path without one is a static-analysis error rather than a silent miss.
 */
enum WriteKind: string
{
    /** A collab save (`PUT files/collaboration`): rolling head, no forced seal. */
    case Collab = 'collab';

    /** Any other write over existing content: the head gets a forced seal first. */
    case Outside = 'outside';

    /** A new file or folder. */
    case Create = 'create';

    /** Binary content (Doc attachment images): the actor is passed, no version is recorded. */
    case Binary = 'binary';

    /**
     * Not a write: the index found a file or folder already on disk (reindex,
     * lazy lookups, parents minted on the way). History starts at its first write.
     */
    case Discovered = 'discovered';

    public function recordsVersion(): bool
    {
        return $this !== self::Binary && $this !== self::Discovered;
    }

    public function forcesSeal(): bool
    {
        return $this === self::Outside || $this === self::Create;
    }
}
