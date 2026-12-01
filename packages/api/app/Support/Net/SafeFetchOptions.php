<?php

declare(strict_types=1);

namespace App\Support\Net;

use Closure;

/**
 * Per-caller limits for {@see SsrfSafeHttpFetcher}. The guards themselves
 * (public IP, DNS pin, no proxy, redirect re-check) are not optional.
 */
final class SafeFetchOptions
{
    /**
     * @param  array<string, string>  $headers  Request headers (never cookies or Authorization).
     * @param  list<int>|null  $allowedPorts  Null allows any port.
     * @param  bool  $truncateAtCap  True keeps the first `$maxBytes` of a longer body; false refuses it.
     * @param  (Closure(string): bool)|null  $refuseHost  Gets the normalized host of every hop; true refuses it.
     * @param  (Closure(string): string)|null  $rewriteLocation  Maps a raw redirect Location before it is resolved.
     */
    public function __construct(
        public readonly int $maxBytes,
        public readonly int $maxRedirects,
        public readonly int $timeoutSeconds,
        public readonly int $connectTimeoutSeconds,
        public readonly array $headers = [],
        public readonly ?array $allowedPorts = null,
        public readonly bool $rejectUserInfo = false,
        public readonly bool $truncateAtCap = false,
        public readonly ?Closure $refuseHost = null,
        public readonly ?Closure $rewriteLocation = null,
    ) {}
}
