<?php

declare(strict_types=1);

namespace App\Support\Net;

/**
 * The last hop of a {@see SsrfSafeHttpFetcher} fetch: any status, the body
 * already capped.
 */
final class SafeFetchResponse
{
    /**
     * @param  array<string, string>  $headers  Lower-case names, first value only.
     */
    public function __construct(
        public readonly string $url,
        public readonly int $status,
        public readonly array $headers,
        public readonly string $body,
        public readonly bool $truncated = false,
    ) {}

    public function successful(): bool
    {
        return $this->status >= 200 && $this->status < 300;
    }

    public function header(string $name): string
    {
        return $this->headers[strtolower($name)] ?? '';
    }
}
