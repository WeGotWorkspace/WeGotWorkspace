<?php

declare(strict_types=1);

namespace App\Services\Mail\Mime;

/** Header value helpers: RFC 2047 words, parameters, charsets. */
final class MimeHeaderValue
{
    /** Decode RFC 2047 encoded words to UTF-8; plain text passes through. */
    public static function decodeWords(string $value): string
    {
        if (! str_contains($value, '=?')) {
            return self::toUtf8($value, null);
        }
        // Whitespace between two encoded words is not shown (RFC 2047 §6.2).
        $value = preg_replace('/(\?=)\s+(=\?)/', '$1$2', $value) ?? $value;
        $decoded = preg_replace_callback(
            '/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/',
            static function (array $m): string {
                $charset = strtolower(explode('*', $m[1], 2)[0]);
                $bytes = strtolower($m[2]) === 'b'
                    ? (string) base64_decode($m[3], false)
                    : quoted_printable_decode(str_replace('_', ' ', $m[3]));

                return self::toUtf8($bytes, $charset);
            },
            $value,
        );

        // Raw 8-bit bytes around the encoded words are not valid UTF-8 either.
        return self::toUtf8($decoded ?? $value, 'utf-8');
    }

    /** Bytes in `$charset` (null: UTF-8 or Latin-1 guess) to valid UTF-8. */
    public static function toUtf8(string $bytes, ?string $charset): string
    {
        $charset = $charset !== null ? strtolower(trim($charset, " \t\"'")) : null;
        if ($charset === null || in_array($charset, ['utf-8', 'utf8', 'us-ascii', 'ascii'], true)) {
            if (mb_check_encoding($bytes, 'UTF-8')) {
                return $bytes;
            }
            $charset = $charset === null ? 'windows-1252' : 'utf-8';
        }
        if ($charset === 'iso-8859-1' || $charset === 'latin1') {
            $charset = 'windows-1252';
        }
        if (in_array(strtoupper($charset), array_map('strtoupper', mb_list_encodings()), true)) {
            $converted = @mb_convert_encoding($bytes, 'UTF-8', $charset);
            if (is_string($converted) && mb_check_encoding($converted, 'UTF-8')) {
                return $converted;
            }
        }

        return mb_scrub($bytes, 'UTF-8');
    }

    /**
     * Parameters of a structured header (`type/sub; a=b; c="d"`), names
     * lower-case, RFC 2231 continuations and charsets joined.
     *
     * @return array<string, string>
     */
    public static function params(string $value): array
    {
        $params = [];
        preg_match_all('/;\s*([A-Za-z0-9_\-.*]+)\s*=\s*("(?:[^"\\\\]|\\\\.)*"|[^;]*)/', $value, $matches, PREG_SET_ORDER);
        $continued = [];
        foreach ($matches as $m) {
            $name = strtolower($m[1]);
            $raw = trim($m[2]);
            if (str_starts_with($raw, '"')) {
                $raw = stripcslashes(substr($raw, 1, -1));
            }
            if (preg_match('/^(.+?)\*(\d+)?(\*)?$/', $name, $c) === 1) {
                $continued[$c[1]][(int) ($c[2] ?? 0)] = [$raw, isset($c[3]) || ($c[2] ?? '') === ''];

                continue;
            }
            $params[$name] = $raw;
        }
        foreach ($continued as $name => $pieces) {
            ksort($pieces);
            $joined = '';
            $charset = null;
            foreach ($pieces as $i => [$piece, $encoded]) {
                if ($encoded) {
                    if ($i === 0 && preg_match("/^([^']*)'[^']*'(.*)$/", $piece, $e) === 1) {
                        $charset = $e[1] !== '' ? $e[1] : null;
                        $piece = $e[2];
                    }
                    $piece = rawurldecode($piece);
                }
                $joined .= $piece;
            }
            $params[$name] = self::toUtf8($joined, $charset);
        }

        return $params;
    }
}
