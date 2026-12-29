<?php

declare(strict_types=1);

namespace App\Services\Mail\Images;

/**
 * The remote image URLs an HTML message would load (#401): `src`, `background`, `poster`,
 * `srcset` and CSS `url()` in style attributes and blocks. Values are entity-decoded, as the
 * browser's DOM sees them, and a protocol-relative `//host/x` reads as https. Only http(s).
 * The client rewrites exactly these to the proxy; anything not listed stays blocked.
 */
final class MailRemoteImageUrls
{
    public const MAX_URLS = 200;

    public const MAX_URL_LENGTH = 2048;

    /** @return list<string> */
    public static function extract(string $html): array
    {
        $found = [];
        $attribute = '/\b(src|background|poster|srcset)\s*=\s*(?:"([^"]*)"|\'([^\']*)\'|([^\s>]+))/i';
        if (preg_match_all($attribute, $html, $matches, PREG_SET_ORDER) !== false) {
            foreach ($matches as $match) {
                $raw = ($match[2] ?? '').($match[3] ?? '').($match[4] ?? '');
                $value = html_entity_decode($raw, ENT_QUOTES | ENT_HTML5, 'UTF-8');
                if (strtolower($match[1]) === 'srcset') {
                    foreach (explode(',', $value) as $candidate) {
                        $found[] = preg_split('/\s+/', trim($candidate))[0] ?? '';
                    }
                } else {
                    $found[] = $value;
                }
            }
        }
        // In a style attribute the quotes around a url() may be entities (`&quot;`).
        $decoded = html_entity_decode($html, ENT_QUOTES | ENT_HTML5, 'UTF-8');
        if (preg_match_all('/url\(\s*(?:"([^"]*)"|\'([^\']*)\'|([^)\s]*))\s*\)/i', $decoded, $urls, PREG_SET_ORDER) !== false) {
            foreach ($urls as $match) {
                $found[] = ($match[1] ?? '').($match[2] ?? '').($match[3] ?? '');
            }
        }

        $out = [];
        foreach ($found as $url) {
            $url = self::normalize($url);
            if ($url !== null) {
                $out[$url] = true;
            }
            if (count($out) >= self::MAX_URLS) {
                break;
            }
        }

        return array_keys($out);
    }

    /** The URL the proxy fetches, or null when it is not a remote http(s) URL. */
    public static function normalize(string $url): ?string
    {
        $url = trim($url);
        if (str_starts_with($url, '//')) {
            $url = 'https:'.$url;
        }
        if (strlen($url) > self::MAX_URL_LENGTH || preg_match('~^https?://[^/\s?#]+~i', $url) !== 1) {
            return null;
        }

        return preg_match('/[\x00-\x20\x7f]/', $url) === 1 ? null : $url;
    }
}
