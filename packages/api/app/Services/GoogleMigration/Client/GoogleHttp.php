<?php

declare(strict_types=1);

namespace App\Services\GoogleMigration\Client;

use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\PendingRequest;
use Illuminate\Http\Client\Response;
use Illuminate\Support\Facades\Http;

/**
 * Google API calls as one person, with backoff on 429, 5xx and rate-limit 403 (#2930).
 * Scopes are given per data type; the scope set that works is remembered per type.
 */
final class GoogleHttp
{
    private const MAX_ATTEMPTS = 6;

    /**
     * @var array<string, list<string>> type => scope set that worked
     */
    private array $resolved = [];

    /**
     * @var array{requests: int, retries: int, bytes: int}
     */
    public array $stats = ['requests' => 0, 'retries' => 0, 'bytes' => 0];

    /**
     * @var \Closure(int): void
     */
    private \Closure $sleeper;

    public function __construct(private readonly GoogleTokenSource $tokens, ?\Closure $sleeper = null)
    {
        $this->sleeper = $sleeper ?? static function (int $ms): void {
            usleep($ms * 1000);
        };
    }

    public function clientId(): string
    {
        return $this->tokens->clientId();
    }

    /**
     * The scope set for a type, read-only first.
     *
     * @return list<string>
     */
    public function scopesFor(string $subject, string $type): array
    {
        if (isset($this->resolved[$type])) {
            return $this->resolved[$type];
        }
        $last = null;
        foreach (GoogleScopes::candidates($type) as $set) {
            try {
                $this->tokens->token($subject, $set);

                return $this->resolved[$type] = $set;
            } catch (GoogleAuthException $e) {
                $last = $e;
                if ($e->errorCode !== 'unauthorized_client' && $e->errorCode !== 'access_denied') {
                    throw $e;
                }
            }
        }

        throw $last ?? new GoogleAuthException('unauthorized_client', "No scope for {$type}.");
    }

    /**
     * @param  array<string, scalar>  $query
     * @return array<string, mixed>
     */
    public function getJson(string $subject, string $type, string $url, array $query = []): array
    {
        $response = $this->send($subject, $type, static fn (PendingRequest $r): Response => $r->get($url, $query), $url);
        $json = $response->json();

        return is_array($json) ? $json : [];
    }

    /**
     * Follow nextPageToken. Returns every item `$listKey` holds across pages.
     *
     * @param  array<string, scalar>  $query
     * @return list<array<string, mixed>>
     */
    public function paged(string $subject, string $type, string $url, string $listKey, array $query = []): array
    {
        $items = [];
        $pageToken = null;
        do {
            $page = $this->getJson($subject, $type, $url, $query + ($pageToken !== null ? ['pageToken' => $pageToken] : []));
            foreach ((array) ($page[$listKey] ?? []) as $item) {
                if (is_array($item)) {
                    $items[] = $item;
                }
            }
            $pageToken = is_string($page['nextPageToken'] ?? null) && $page['nextPageToken'] !== '' ? $page['nextPageToken'] : null;
        } while ($pageToken !== null);

        return $items;
    }

    /** A WebDAV-style request (CalDAV/CardDAV), body returned as text. */
    public function dav(string $subject, string $type, string $method, string $url, string $body, int $depth = 1): string
    {
        $response = $this->send(
            $subject,
            $type,
            static fn (PendingRequest $r): Response => $r->withHeaders(['Depth' => (string) $depth])
                ->withBody($body, 'application/xml; charset=utf-8')
                ->send($method, $url),
            $url,
        );

        return $response->body();
    }

    /** Plain GET, body as text (an ICS file, an export). */
    public function getText(string $subject, string $type, string $url): string
    {
        return $this->send($subject, $type, static fn (PendingRequest $r): Response => $r->get($url), $url)->body();
    }

    /**
     * Stream a download to a file; the bytes are never held in one PHP string.
     *
     * @param  array<string, scalar>  $query
     */
    public function download(string $subject, string $type, string $url, string $toPath, array $query = []): int
    {
        $this->send(
            $subject,
            $type,
            static fn (PendingRequest $r): Response => $r->withOptions(['sink' => $toPath])->timeout(600)->get($url, $query),
            $url,
            $toPath,
        );
        clearstatcache(true, $toPath);
        $size = is_file($toPath) ? (int) filesize($toPath) : 0;
        $this->stats['bytes'] += $size;

        return $size;
    }

    /**
     * @param  \Closure(PendingRequest): Response  $call
     */
    private function send(string $subject, string $type, \Closure $call, string $url, ?string $sinkPath = null): Response
    {
        $scopes = $this->scopesFor($subject, $type);
        for ($attempt = 0; ; $attempt++) {
            $this->stats['requests']++;
            try {
                $request = Http::withToken($this->tokens->token($subject, $scopes))->timeout(120);
                $response = $call($request);
            } catch (ConnectionException $e) {
                if ($attempt + 1 < self::MAX_ATTEMPTS) {
                    $this->backoff($attempt, null);

                    continue;
                }
                throw new GoogleRequestException(0, 'Google could not be reached: '.self::host($url));
            }

            if ($attempt + 1 < self::MAX_ATTEMPTS && self::retryable($response)) {
                $this->backoff($attempt, $response->header('Retry-After'));

                continue;
            }
            if (! $response->successful()) {
                throw new GoogleRequestException(
                    $response->status(),
                    sprintf('%s %d: %s', self::host($url), $response->status(), mb_substr(self::errorMessage($response), 0, 300)),
                );
            }
            if ($sinkPath === null) {
                $this->stats['bytes'] += strlen($response->body());
            }

            return $response;
        }
    }

    private static function retryable(Response $response): bool
    {
        $status = $response->status();
        if ($status === 429 || $status >= 500) {
            return true;
        }

        return $status === 403 && preg_match('/rateLimitExceeded|userRateLimitExceeded/', $response->body()) === 1;
    }

    private function backoff(int $attempt, ?string $retryAfter): void
    {
        $this->stats['retries']++;
        $ms = $retryAfter !== null && ctype_digit($retryAfter)
            ? (int) min(60_000, (int) $retryAfter * 1000)
            : (int) min(32_000, 500 * (2 ** $attempt)) + random_int(0, 250);
        ($this->sleeper)($ms);
    }

    private static function errorMessage(Response $response): string
    {
        $json = $response->json();
        if (is_array($json) && is_array($json['error'] ?? null) && is_string($json['error']['message'] ?? null)) {
            return $json['error']['message'];
        }

        return trim(strip_tags($response->body()));
    }

    private static function host(string $url): string
    {
        return (string) (parse_url($url, PHP_URL_HOST) ?: 'google');
    }
}
