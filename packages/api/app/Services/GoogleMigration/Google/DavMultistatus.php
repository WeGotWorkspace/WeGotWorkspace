<?php

declare(strict_types=1);

namespace App\Services\GoogleMigration\Google;

/** Minimal multistatus reading for Google's CalDAV/CardDAV answers (#2930). */
final class DavMultistatus
{
    /**
     * @return list<array{href: string, data: string}>
     */
    public static function parse(string $xml, string $dataTag): array
    {
        $out = [];
        preg_match_all('#<(?:[\w-]+:)?response\b[^>]*>(.*?)</(?:[\w-]+:)?response>#s', $xml, $responses);
        foreach ($responses[1] as $response) {
            if (preg_match('#<(?:[\w-]+:)?href>([^<]+)<#', $response, $href) !== 1) {
                continue;
            }
            if (preg_match('#<(?:[\w-]+:)?'.preg_quote($dataTag, '#').'\b[^>]*>(.*?)</(?:[\w-]+:)?'.preg_quote($dataTag, '#').'>#s', $response, $data) !== 1) {
                continue;
            }
            $text = self::unescape($data[1]);
            if (trim($text) !== '') {
                $out[] = ['href' => self::unescape($href[1]), 'data' => $text];
            }
        }

        return $out;
    }

    /**
     * @return list<string>
     */
    public static function hrefs(string $xml): array
    {
        preg_match_all('#<(?:[\w-]+:)?href>([^<]+)</(?:[\w-]+:)?href>#', $xml, $m);

        return array_map(self::unescape(...), $m[1]);
    }

    private static function unescape(string $s): string
    {
        if (str_starts_with(ltrim($s), '<![CDATA[')) {
            $s = preg_replace('#^\s*<!\[CDATA\[(.*)\]\]>\s*$#s', '$1', $s) ?? $s;

            return $s;
        }

        return html_entity_decode($s, ENT_QUOTES | ENT_XML1, 'UTF-8');
    }
}
