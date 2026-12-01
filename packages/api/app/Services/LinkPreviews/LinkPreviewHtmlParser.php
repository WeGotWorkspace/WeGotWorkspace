<?php

declare(strict_types=1);

namespace App\Services\LinkPreviews;

use DOMDocument;
use DOMElement;
use DOMXPath;

/**
 * Reads plain-text preview metadata from the head of an outside page (#2492).
 * Charset first (header, then meta, then UTF-8), converted to UTF-8 before
 * DOMDocument sees it. Every value is plain text: entities decoded, control
 * and bidi-override characters removed, whitespace collapsed, cut on a
 * grapheme boundary.
 */
final class LinkPreviewHtmlParser
{
    public const TITLE_MAX = 200;

    public const DESCRIPTION_MAX = 300;

    public const SITE_NAME_MAX = 80;

    private const CHARSET_SNIFF_BYTES = 1024;

    private const NOT_TEXT_CHARSETS = ['base64', 'uuencode', 'html-entities', 'html', 'qprint', 'quoted-printable', '7bit', '8bit', 'pass', 'auto', 'wchar'];

    /** C0/C1 controls (newlines and tabs among them) become spaces. */
    private const CONTROL_PATTERN = '/\p{Cc}/u';

    /** Bidi embeddings, overrides, isolates and directional marks are dropped. */
    private const BIDI_PATTERN = '/[\x{200E}\x{200F}\x{061C}\x{202A}-\x{202E}\x{2066}-\x{2069}]/u';

    /**
     * Null when the page has no title.
     *
     * @return array{title: string, description: string|null, siteName: string|null, imageUrl: string|null, iconUrls: list<string>}|null
     */
    public function parse(string $html, string $contentType, string $finalUrl): ?array
    {
        $utf8 = $this->toUtf8($this->head($html), $contentType);
        $document = new DOMDocument;
        $previous = libxml_use_internal_errors(true);
        try {
            $loaded = $document->loadHTML('<?xml encoding="UTF-8">'.$utf8, LIBXML_NONET | LIBXML_NOERROR | LIBXML_NOWARNING);
        } finally {
            libxml_clear_errors();
            libxml_use_internal_errors($previous);
        }
        if (! $loaded) {
            return null;
        }
        $xpath = new DOMXPath($document);

        $title = $this->firstText([
            $this->meta($xpath, 'og:title'),
            $this->meta($xpath, 'twitter:title'),
            $this->titleElement($xpath),
        ], self::TITLE_MAX);
        if ($title === null) {
            return null;
        }

        $image = $this->firstUrl([
            $this->meta($xpath, 'og:image'),
            $this->meta($xpath, 'og:image:secure_url'),
            $this->meta($xpath, 'twitter:image'),
        ], $finalUrl);

        return [
            'title' => $title,
            'description' => $this->firstText([
                $this->meta($xpath, 'og:description'),
                $this->meta($xpath, 'description'),
            ], self::DESCRIPTION_MAX),
            'siteName' => $this->firstText([$this->meta($xpath, 'og:site_name')], self::SITE_NAME_MAX),
            'imageUrl' => $image,
            'iconUrls' => $this->iconUrls($xpath, $finalUrl),
        ];
    }

    public static function cleanText(string $text, int $max): string
    {
        // DOMDocument already decoded entities; decoding again would turn a literal "&amp;" into "&".
        $text = (string) preg_replace(self::CONTROL_PATTERN, ' ', $text);
        $text = (string) preg_replace(self::BIDI_PATTERN, '', $text);
        $text = trim((string) preg_replace('/\s+/u', ' ', $text));
        if (function_exists('grapheme_strlen') && function_exists('grapheme_substr')) {
            $length = grapheme_strlen($text);
            if (is_int($length) && $length > $max) {
                $cut = grapheme_substr($text, 0, $max);

                return is_string($cut) ? rtrim($cut) : '';
            }

            return $text;
        }

        return mb_strlen($text) > $max ? rtrim(mb_substr($text, 0, $max)) : $text;
    }

    /**
     * Resolve a URL from the page against the page's final URL. Only http(s)
     * results are kept.
     */
    public static function resolveUrl(string $reference, string $base): ?string
    {
        $reference = trim($reference);
        if ($reference === '' || preg_match('/[\x00-\x20]/', $reference) === 1) {
            return null;
        }
        if (preg_match('#^[a-z][a-z0-9+.-]*:#i', $reference) === 1) {
            return preg_match('#^https?://#i', $reference) === 1 ? $reference : null;
        }
        $parts = parse_url($base);
        if (! is_array($parts) || ! isset($parts['scheme'], $parts['host'])) {
            return null;
        }
        if (str_starts_with($reference, '//')) {
            return $parts['scheme'].':'.$reference;
        }
        $origin = $parts['scheme'].'://'.$parts['host'].(isset($parts['port']) ? ':'.$parts['port'] : '');
        if (str_starts_with($reference, '/')) {
            return $origin.$reference;
        }
        $path = (string) ($parts['path'] ?? '/');
        $dir = substr($path, 0, (int) strrpos($path, '/') + 1);

        return $origin.($dir === '' ? '/' : $dir).$reference;
    }

    private function head(string $html): string
    {
        $end = stripos($html, '</head>');

        return $end === false ? $html : substr($html, 0, $end + 7);
    }

    private function toUtf8(string $html, string $contentType): string
    {
        $charset = $this->charsetFromHeader($contentType) ?? $this->charsetFromMeta($html);
        $encoding = $charset !== null ? $this->knownEncoding($charset) : null;
        $encoding ??= 'UTF-8';

        $converted = @mb_convert_encoding($html, 'UTF-8', $encoding);
        if (! is_string($converted)) {
            return '';
        }

        // libxml would honour a meta charset over the XML declaration and decode the UTF-8 again.
        return (string) preg_replace('/(<meta[^>]+charset\s*=\s*["\']?\s*)[A-Za-z0-9._:-]+/i', '${1}utf-8', $converted);
    }

    private function charsetFromHeader(string $contentType): ?string
    {
        if (preg_match('/charset\s*=\s*["\']?([A-Za-z0-9._:-]+)/i', $contentType, $match) === 1) {
            return $match[1];
        }

        return null;
    }

    private function charsetFromMeta(string $html): ?string
    {
        $start = substr($html, 0, self::CHARSET_SNIFF_BYTES);
        if (preg_match('/<meta[^>]+charset\s*=\s*["\']?\s*([A-Za-z0-9._:-]+)/i', $start, $match) === 1) {
            return $match[1];
        }

        return null;
    }

    /**
     * The charset label when mbstring can decode text from it, else null.
     * Transfer encodings mbstring also accepts (base64, quoted-printable,
     * HTML entities, …) are not page charsets.
     */
    private function knownEncoding(string $charset): ?string
    {
        if (in_array(strtolower($charset), self::NOT_TEXT_CHARSETS, true)) {
            return null;
        }
        try {
            mb_convert_encoding('', 'UTF-8', $charset);
        } catch (\ValueError) {
            return null;
        }

        return $charset;
    }

    private function meta(DOMXPath $xpath, string $name): ?string
    {
        $lower = 'translate(%s, "ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz")';
        $query = sprintf(
            '//meta[%s = "%s" or %s = "%s"]',
            sprintf($lower, '@property'),
            $name,
            sprintf($lower, '@name'),
            $name,
        );
        $nodes = $xpath->query($query);
        if ($nodes === false) {
            return null;
        }
        foreach ($nodes as $node) {
            if ($node instanceof DOMElement && trim($node->getAttribute('content')) !== '') {
                return $node->getAttribute('content');
            }
        }

        return null;
    }

    private function titleElement(DOMXPath $xpath): ?string
    {
        $nodes = $xpath->query('//title');
        $node = $nodes !== false ? $nodes->item(0) : null;

        return $node instanceof DOMElement ? $node->textContent : null;
    }

    /**
     * @param  list<string|null>  $candidates
     */
    private function firstText(array $candidates, int $max): ?string
    {
        foreach ($candidates as $candidate) {
            if ($candidate === null) {
                continue;
            }
            $text = self::cleanText($candidate, $max);
            if ($text !== '') {
                return $text;
            }
        }

        return null;
    }

    /**
     * @param  list<string|null>  $candidates
     */
    private function firstUrl(array $candidates, string $base): ?string
    {
        foreach ($candidates as $candidate) {
            $url = $candidate !== null ? self::resolveUrl($candidate, $base) : null;
            if ($url !== null) {
                return $url;
            }
        }

        return null;
    }

    /**
     * `<link rel="icon">`, `shortcut icon` or `apple-touch-icon` in page
     * order (SVG skipped), then `/favicon.ico` on the final host.
     *
     * @return list<string>
     */
    private function iconUrls(DOMXPath $xpath, string $finalUrl): array
    {
        $urls = [];
        $nodes = $xpath->query('//link[@rel and @href]');
        foreach ($nodes !== false ? $nodes : [] as $node) {
            if (! $node instanceof DOMElement) {
                continue;
            }
            $rels = preg_split('/\s+/', strtolower(trim($node->getAttribute('rel')))) ?: [];
            if (! in_array('icon', $rels, true) && ! in_array('apple-touch-icon', $rels, true)) {
                continue;
            }
            if ($this->isSvgLink($node)) {
                continue;
            }
            $url = self::resolveUrl($node->getAttribute('href'), $finalUrl);
            if ($url !== null) {
                $urls[$url] = $url;
            }
        }
        $favicon = self::resolveUrl('/favicon.ico', $finalUrl);
        if ($favicon !== null) {
            $urls[$favicon] = $favicon;
        }

        return array_values($urls);
    }

    /** SVG is never accepted, so an SVG icon is not worth a request. */
    private function isSvgLink(DOMElement $node): bool
    {
        if (str_contains(strtolower($node->getAttribute('type')), 'svg')) {
            return true;
        }
        $path = parse_url($node->getAttribute('href'), PHP_URL_PATH);

        return is_string($path) && str_ends_with(strtolower($path), '.svg');
    }
}
