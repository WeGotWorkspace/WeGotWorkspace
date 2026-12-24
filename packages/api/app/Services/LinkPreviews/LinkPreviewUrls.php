<?php

declare(strict_types=1);

namespace App\Services\LinkPreviews;

use App\Support\Net\HostNormalizer;

/**
 * URL rules shared by the preview fetch and the message body match (#2492).
 *
 * {@see extractFromBody()} mirrors the client tokenizer in
 * `packages/apps/src/lib/meetings/meet-chat-urls.ts` rule for rule. Both run
 * against `tests/fixtures/chat-url-extraction.json`.
 */
final class LinkPreviewUrls
{
    /**
     * JS `\s` also matches Unicode spaces; PCRE `\s` does not, so they are listed.
     */
    private const SPLIT_PATTERN = '/(?:https?:\/\/|www\.)[^\s\x{00A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]+/iu';

    /** Substrings of a query key that mark a secret: access_token, api_key, X-Amz-Signature, … */
    private const TOKEN_KEY_PARTS = ['token', 'sig', 'key', 'auth', 'password', 'secret', 'session'];

    /** Short words matched only as a whole key; inside other keys they are harmless. */
    private const TOKEN_KEYS_EXACT = ['code', 'otp', 'state', 'reset', 'invite', 'magic'];

    /** Common harmless keys that contain a marker above. */
    private const HARMLESS_KEYS = ['author', 'authors', 'design', 'designer', 'keyword', 'keywords', 'signup'];

    /**
     * URLs in a message body, in order and without duplicates, spelled the way
     * the client tokenizer spells them (not normalized).
     *
     * @return list<string>
     */
    public static function extractFromBody(string $body): array
    {
        if (preg_match_all(self::SPLIT_PATTERN, $body, $matches) === false) {
            return [];
        }

        $urls = [];
        foreach ($matches[0] as $raw) {
            $trimmed = (string) preg_replace('/[),.;!?]+$/u', '', $raw);
            $url = preg_match('/^https?:\/\//i', $trimmed) === 1 ? $trimmed : 'https://'.$trimmed;
            $urls[$url] = $url;
        }

        return array_values($urls);
    }

    /**
     * True when the body still holds this preview's URL: both sides
     * normalized, exact match only. `https://a.com` never matches a body that
     * only has `https://a.com/other`.
     */
    public static function bodyContains(string $body, string $previewUrl): bool
    {
        $wanted = self::normalize($previewUrl);
        if ($wanted === null) {
            return false;
        }
        foreach (self::extractFromBody($body) as $url) {
            if (self::normalize($url) === $wanted) {
                return true;
            }
        }

        return false;
    }

    /**
     * Lower-case scheme and host, default port dropped, trailing host dot
     * dropped, IDN as punycode, fragment dropped. Path and query keep their
     * case. Null when the string is not an absolute http(s) URL.
     */
    public static function normalize(string $url): ?string
    {
        $parts = parse_url(trim($url));
        if (! is_array($parts) || ! isset($parts['scheme'], $parts['host'])) {
            return null;
        }
        $scheme = strtolower($parts['scheme']);
        if ($scheme !== 'http' && $scheme !== 'https') {
            return null;
        }
        $host = HostNormalizer::normalize($parts['host']);
        if ($host === '') {
            return null;
        }
        if (str_contains($host, ':')) {
            $host = '['.$host.']';
        }

        $normalized = $scheme.'://';
        if (isset($parts['user'])) {
            $normalized .= $parts['user'].(isset($parts['pass']) ? ':'.$parts['pass'] : '').'@';
        }
        $normalized .= $host;
        $port = $parts['port'] ?? null;
        if ($port !== null && ! ($scheme === 'http' && $port === 80) && ! ($scheme === 'https' && $port === 443)) {
            $normalized .= ':'.$port;
        }
        $normalized .= $parts['path'] ?? '';
        if (isset($parts['query'])) {
            $normalized .= '?'.$parts['query'];
        }

        return $normalized;
    }

    /**
     * True when any query key looks like it carries a secret. Such a URL is
     * never fetched: a fetch could spend a one-time link or store a token.
     */
    public static function hasTokenLikeQueryKey(string $url): bool
    {
        $query = parse_url($url, PHP_URL_QUERY);
        if (! is_string($query) || $query === '') {
            return false;
        }

        foreach (preg_split('/[&;]/', $query) ?: [] as $pair) {
            $key = strtolower(trim(rawurldecode(str_replace('+', ' ', explode('=', $pair, 2)[0]))));
            if ($key === '' || in_array($key, self::HARMLESS_KEYS, true)) {
                continue;
            }
            if (in_array($key, self::TOKEN_KEYS_EXACT, true)) {
                return true;
            }
            foreach (self::TOKEN_KEY_PARTS as $part) {
                if (str_contains($key, $part)) {
                    return true;
                }
            }
        }

        return false;
    }
}
