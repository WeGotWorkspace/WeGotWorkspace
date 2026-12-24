<?php

declare(strict_types=1);

namespace App\Services\Mail\Images;

use App\Support\Images\ImageSniffer;
use App\Support\Net\SafeFetchException;
use App\Support\Net\SafeFetchOptions;
use App\Support\Net\SsrfSafeHttpFetcher;

/**
 * Remote images in mail, fetched by the server (#401) so the sender never sees the reader's
 * address, browser or cookies, and so a message opened again costs no fetch.
 *
 * Every fetch goes through {@see SsrfSafeHttpFetcher} (public addresses only, DNS pinned,
 * every redirect checked again, at most 3), with no cookies, no Referer and a generic
 * User-Agent, 5 MB at most. Only PNG, JPEG, GIF, WebP and ICO by their magic bytes are kept;
 * SVG is refused (it is markup, and refusing it is simpler and safer than sandboxing it).
 *
 * Freshness follows the sender's Cache-Control / Expires, clamped to 1–30 days; a stale entry
 * is revalidated with If-None-Match / If-Modified-Since, and served as it is when the sender
 * cannot be reached. A failure is remembered for 10 minutes, so a broken image is not fetched on
 * every view.
 */
final class MailImageProxy
{
    public const MAX_BYTES = 5 * 1024 * 1024;

    public const MIN_FRESH_SECONDS = 86_400;

    public const MAX_FRESH_SECONDS = 30 * 86_400;

    public const FAILURE_SECONDS = 600;

    /** Seconds a stale image is served again when its sender cannot be reached. */
    public const STALE_RETRY_SECONDS = 3_600;

    public const USER_AGENT = 'Mozilla/5.0 (compatible; WeGotWorkspace image proxy)';

    /** @var \Closure(): int */
    private readonly \Closure $clock;

    /** @param  (\Closure(): int)|null  $clock */
    public function __construct(
        private readonly SsrfSafeHttpFetcher $fetcher,
        private readonly MailImageCache $cache,
        ?\Closure $clock = null,
    ) {
        $this->clock = $clock ?? static fn (): int => time();
    }

    /** @return array{path: string, type: string}|null null when the image cannot be shown */
    public function image(string $url): ?array
    {
        $key = MailImageCache::key($url);
        $now = ($this->clock)();
        $entry = $this->cache->get($key);
        if ($entry !== null && $entry['freshUntil'] > $now) {
            return $this->served($key, $entry);
        }

        $headers = ['User-Agent' => self::USER_AGENT, 'Accept' => 'image/avif,image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8'];
        $stale = $entry !== null && $entry['ok'] ? $entry : null;
        if ($stale !== null && $stale['etag'] !== null) {
            $headers['If-None-Match'] = $stale['etag'];
        }
        if ($stale !== null && $stale['lastModified'] !== null) {
            $headers['If-Modified-Since'] = $stale['lastModified'];
        }

        try {
            $response = $this->fetcher->fetch($url, new SafeFetchOptions(
                maxBytes: self::MAX_BYTES,
                maxRedirects: 3,
                timeoutSeconds: 8,
                connectTimeoutSeconds: 4,
                headers: $headers,
                allowedPorts: [80, 443],
                rejectUserInfo: true,
            ));
        } catch (SafeFetchException) {
            return $this->failed($key, $stale, $now);
        }

        if ($response->status === 304 && $stale !== null) {
            $this->cache->refresh($key, $now + $this->freshFor($response->headers));

            return $this->served($key, $stale);
        }
        $type = $response->status === 200 ? ImageSniffer::type($response->body) : null;
        if ($type === null) {
            return $this->failed($key, $response->status >= 500 ? $stale : null, $now);
        }

        $this->cache->putImage(
            $key,
            $response->body,
            $type,
            $this->header($response->headers, 'etag'),
            $this->header($response->headers, 'last-modified'),
            $now + $this->freshFor($response->headers),
        );
        $fresh = $this->cache->get($key);

        return $fresh === null ? null : $this->served($key, $fresh);
    }

    /** @param  array<string, string>  $headers */
    public function freshFor(array $headers): int
    {
        $seconds = self::MIN_FRESH_SECONDS;
        $control = strtolower($headers['cache-control'] ?? '');
        if (preg_match('/(?:^|[,\s])max-age\s*=\s*"?(\d+)/', $control, $match) === 1) {
            $seconds = (int) $match[1];
        } elseif (isset($headers['expires']) && ($expires = strtotime($headers['expires'])) !== false) {
            $seconds = $expires - ($this->clock)();
        }

        return max(self::MIN_FRESH_SECONDS, min(self::MAX_FRESH_SECONDS, $seconds));
    }

    /**
     * @param  array{type: string|null, ok: bool}  $entry
     * @return array{path: string, type: string}|null
     */
    private function served(string $key, array $entry): ?array
    {
        return $entry['ok'] && $entry['type'] !== null
            ? ['path' => $this->cache->imagePath($key), 'type' => $entry['type']]
            : null;
    }

    /**
     * @param  array{type: string|null, etag: string|null, lastModified: string|null, freshUntil: int, ok: bool, size: int}|null  $stale
     * @return array{path: string, type: string}|null
     */
    private function failed(string $key, ?array $stale, int $now): ?array
    {
        if ($stale !== null) {
            $this->cache->refresh($key, $now + self::STALE_RETRY_SECONDS);

            return $this->served($key, $stale);
        }
        $this->cache->putFailure($key, $now + self::FAILURE_SECONDS);

        return null;
    }

    /** @param  array<string, string>  $headers */
    private function header(array $headers, string $name): ?string
    {
        $value = trim($headers[$name] ?? '');

        return $value === '' || strlen($value) > 512 ? null : $value;
    }
}
