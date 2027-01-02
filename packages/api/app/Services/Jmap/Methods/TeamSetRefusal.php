<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

/**
 * One update of a Team/set refused, with its SetError (RFC 8620 §5.3).
 */
final class TeamSetRefusal extends \RuntimeException
{
    /**
     * @param  array<string, mixed>  $setError
     */
    public function __construct(public readonly array $setError)
    {
        parent::__construct((string) ($setError['description'] ?? $setError['type']));
    }
}
