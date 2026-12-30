<?php

declare(strict_types=1);

namespace App\Services\Mail\Mime;

/** HTML to plain text for previews and the plain-text part of a send. */
final class HtmlText
{
    public static function toText(string $html): string
    {
        $html = preg_replace('#<!--.*?(-->|$)#s', ' ', $html) ?? $html;
        // The end of a conditional comment whose start sat in an earlier part (`<![endif]-->`).
        $html = preg_replace('#<!\[endif\]-->|^\s*-->#', ' ', $html) ?? $html;
        $html = preg_replace('#<(script|style|head|title)\b[^>]*>.*?</\1\s*>#is', ' ', $html) ?? $html;
        // A preview reads only the message's first bytes: a block cut before its end tag runs
        // to the end of what was read, and is dropped as a whole, never shown as text.
        $html = preg_replace('#<(script|style|head|title)\b.*$#is', ' ', $html) ?? $html;
        $html = preg_replace('#<br\s*/?>#i', "\n", $html) ?? $html;
        $html = preg_replace('#</(p|div|li|tr|h[1-6]|blockquote)\s*>#i', "\n", $html) ?? $html;
        $html = preg_replace('#<li\b[^>]*>#i', '- ', $html) ?? $html;
        $text = html_entity_decode(strip_tags($html), ENT_QUOTES | ENT_HTML5, 'UTF-8');
        $text = preg_replace("/[ \t\x{00A0}]+/u", ' ', $text) ?? $text;
        $text = preg_replace("/ *\n */", "\n", $text) ?? $text;

        return trim(preg_replace("/\n{3,}/", "\n\n", $text) ?? $text);
    }

    /**
     * Whether a part sent as plain text is really markup (some senders put their HTML, or its
     * tags and entities, in the text/plain part too).
     */
    public static function looksLikeHtml(string $text): bool
    {
        return preg_match('#</?(html|head|body|style|div|span|p|br|table|td|tr|font|img|strong)\b[^>]*>|<!--#i', $text) === 1;
    }

    public static function preview(string $text): string
    {
        // Newsletters pad their hidden preheader with invisible characters (zero-width joiners,
        // soft hyphens): they would fill the line with blanks.
        $text = preg_replace('/[\x{00AD}\x{034F}\x{200B}-\x{200F}\x{2060}\x{FEFF}]+/u', '', $text) ?? $text;
        // A comment's end left in a text part, where its start was the HTML's (`<![endif]-->`).
        $text = preg_replace('#<!\[endif\]-->|^\s*-->#', ' ', $text) ?? $text;
        $flat = self::withoutLeadingCss(trim(preg_replace('/\s+/u', ' ', $text) ?? $text));

        return mb_strlen($flat) > 256 ? rtrim(mb_substr($flat, 0, 255)).'…' : $flat;
    }

    /**
     * Some text parts open with the sender's CSS as bare text (`html, body { … } @media … { … }`):
     * skip those rules, so the line starts at the words. Only rules at the start count, each with
     * a selector of at most 400 characters before its `{` and a block of declarations (or nested
     * rules); braces, comments and `@` words later in the text stay.
     */
    private static function withoutLeadingCss(string $text): string
    {
        // A doctype that lost its `<!DOCTYPE` (`html PUBLIC "…" "…dtd"`).
        $text = preg_replace('#^html PUBLIC "[^"]*"( "[^"]*")?\s*#i', '', $text) ?? $text;
        $text = ltrim($text);
        $at = 0;
        $length = strlen($text);
        while ($at < $length) {
            $rest = ltrim(substr($text, $at));
            $at = $length - strlen($rest);
            // A comment at the start; one never closed runs to the end of what was read.
            if (str_starts_with($rest, '/*')) {
                $close = strpos($rest, '*/', 2);
                $at = $close === false ? $length : $at + $close + 2;

                continue;
            }
            // An at-rule without a block (`@import url(x);`).
            if (preg_match('#^@(import|charset)\b[^{};]*;#i', $rest, $m) === 1) {
                $at += strlen($m[0]);

                continue;
            }
            $open = strpos($text, '{', $at);
            if ($open === false || $open - $at > 400 || str_contains(substr($text, $at, $open - $at), '}')) {
                break;
            }
            $selector = trim(substr($text, $at, $open - $at));
            $depth = 0;
            $end = null;
            for ($i = $open; $i < $length; $i++) {
                if ($text[$i] === '{') {
                    $depth++;
                } elseif ($text[$i] === '}' && --$depth === 0) {
                    $end = $i;
                    break;
                }
            }
            $block = substr($text, $open + 1, max(0, ($end ?? $open) - $open - 1));
            if ($end === null || ! self::looksLikeCssRule($selector, $block)) {
                break;
            }
            $at = $end + 1;
        }

        // CSS trailing the words: an at-rule that opens its block (`@media screen {`), not a word.
        return preg_replace('/\s*@(media|font-face|supports|keyframes)\b[^{}]*\{.*$/is', '', ltrim(substr($text, $at))) ?? '';
    }

    /** Whether `$selector { $block }` reads as a CSS rule, not words that happen to hold braces. */
    private static function looksLikeCssRule(string $selector, string $block): bool
    {
        if (str_starts_with($selector, '@')) {
            return true;
        }
        if (preg_match('/^[\w\s.#,>+~*:\[\]="\'()^$|-]+$/', $selector) !== 1) {
            return false;
        }
        if (trim($block) === '' || str_contains($block, '{')) {
            return true;
        }
        if (! str_contains($block, ':')) {
            return false;
        }

        // A declaration list ends its items with `;`; a lone `name: Ada` after a plain word is prose.
        return str_contains($block, ';')
            || preg_match('/[.#,>+~*:\[]|^(html|body|table|td|th|tr|p|a|img|div|span|h[1-6]|ul|ol|li)$/i', $selector) === 1;
    }
}
