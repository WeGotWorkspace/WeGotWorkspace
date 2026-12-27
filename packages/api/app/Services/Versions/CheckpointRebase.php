<?php

declare(strict_types=1);

namespace App\Services\Versions;

use App\Http\Support\ApiProblem;

/**
 * 409 on a checkpoint upload (spec § Offline, Rebase): the base was thinned
 * or adopted away (`base_missing`), or its content is not the browser's
 * `baseSha256` (`base_changed`). Nothing is stored. The body names the
 * current sealed head, which the browser rebases onto.
 */
final class CheckpointRebase extends \RuntimeException
{
    public const BASE_MISSING = 'base_missing';

    public const BASE_CHANGED = 'base_changed';

    public function __construct(public readonly string $reason, public readonly ?string $headVersionId)
    {
        parent::__construct($reason === self::BASE_MISSING
            ? 'The base version no longer exists.'
            : 'The base version has changed.');
    }

    /** @return array<string, mixed> Problem details (#3142) with the current head. */
    public function body(): array
    {
        return ApiProblem::body(409, $this->getMessage(), $this->reason, ['headVersionId' => $this->headVersionId]);
    }
}
