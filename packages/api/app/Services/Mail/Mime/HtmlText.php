<?php

declare(strict_types=1);

namespace App\Services\Mail\Mime;

/** HTML to plain text for previews and the plain-text part of a send. */
final class HtmlText
{
    public static function toText(string $html): string
    {
        $html = preg_replace('#<(script|style|head|title)\b[^>]*>.*?</\1\s*>#is', ' ', $html) ?? $html;
        $html = preg_replace('#<br\s*/?>#i', "\n", $html) ?? $html;
        $html = preg_replace('#</(p|div|li|tr|h[1-6]|blockquote)\s*>#i', "\n", $html) ?? $html;
        $html = preg_replace('#<li\b[^>]*>#i', '- ', $html) ?? $html;
        $text = html_entity_decode(strip_tags($html), ENT_QUOTES | ENT_HTML5, 'UTF-8');
        $text = preg_replace("/[ \t\x{00A0}]+/u", ' ', $text) ?? $text;
        $text = preg_replace("/ *\n */", "\n", $text) ?? $text;

        return trim(preg_replace("/\n{3,}/", "\n\n", $text) ?? $text);
    }

    public static function preview(string $text): string
    {
        $flat = trim(preg_replace('/\s+/u', ' ', $text) ?? $text);

        return mb_strlen($flat) > 256 ? rtrim(mb_substr($flat, 0, 255)).'…' : $flat;
    }
}
