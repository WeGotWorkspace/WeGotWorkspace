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
        $html = preg_replace('#(<!\[endif\])?-->#', ' ', $html) ?? $html;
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
        $text = preg_replace('#(<!\[endif\])?-->#', ' ', $text) ?? $text;
        $flat = self::withoutLeadingCss(trim(preg_replace('/\s+/u', ' ', $text) ?? $text));

        return mb_strlen($flat) > 256 ? rtrim(mb_substr($flat, 0, 255)).'…' : $flat;
    }

    /**
     * Some text parts open with the sender's CSS as bare text (`html, body { … } @media … { … }`):
     * skip those rules, so the line starts at the words. Only rules at the start, each with a
     * selector of at most 400 characters before its `{`, count; braces later in the text stay.
     */
    private static function withoutLeadingCss(string $text): string
    {
        // CSS comments, and from the first at-rule on: what follows is the sender's CSS.
        $text = preg_replace('#/\*.*?(\*/|$)#s', ' ', $text) ?? $text;
        $text = preg_replace('#\s*@(media|font-face|import|supports|charset|keyframes)\b.*$#is', '', $text) ?? $text;
        $text = trim(preg_replace('/\s+/u', ' ', $text) ?? $text);
        // A doctype that lost its `<!DOCTYPE` (`html PUBLIC "…" "…dtd"`).
        $text = preg_replace('#^html PUBLIC "[^"]*"( "[^"]*")?\s*#i', '', $text) ?? $text;
        $at = 0;
        $length = strlen($text);
        while ($at < $length) {
            $open = strpos($text, '{', $at);
            if ($open === false || $open - $at > 400 || str_contains(substr($text, $at, $open - $at), '}')) {
                break;
            }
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
            if ($end === null || (trim($block) !== '' && ! str_contains($block, ':'))) {
                break;
            }
            $at = $end + 1;
        }

        return ltrim(substr($text, $at));
    }
}
