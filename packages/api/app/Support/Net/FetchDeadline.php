<?php

declare(strict_types=1);

namespace App\Support\Net;

use Illuminate\Support\Carbon;

/**
 * One time budget shared by several {@see SsrfSafeHttpFetcher} calls. DNS
 * lookups cannot be given a timeout, so the fetcher checks the budget before
 * every hop and gives each request at most what is left.
 *
 * Reads the clock through Carbon so tests can move it with `travel()`.
 */
final class FetchDeadline
{
    private function __construct(private readonly float $endsAt) {}

    public static function in(float $seconds): self
    {
        return new self(self::now() + $seconds);
    }

    public function remaining(): float
    {
        return max(0.0, $this->endsAt - self::now());
    }

    public function allows(float $seconds): bool
    {
        return $this->remaining() >= $seconds;
    }

    private static function now(): float
    {
        return (float) Carbon::now()->format('U.u');
    }
}
