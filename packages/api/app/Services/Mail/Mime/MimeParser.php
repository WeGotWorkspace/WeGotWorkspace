<?php

declare(strict_types=1);

namespace App\Services\Mail\Mime;

use App\Services\Imap\MailHeaders;

/**
 * Parses a raw RFC 5322 message into MIME parts. Bounded: at most
 * MAX_DEPTH levels and MAX_PARTS parts; anything deeper stays one opaque part.
 */
final class MimeParser
{
    private const MAX_DEPTH = 16;

    private const MAX_PARTS = 400;

    private int $parts = 0;

    public static function parse(string $raw): MimePart
    {
        return (new self)->part($raw, '', 0);
    }

    /**
     * Split raw bytes at the first empty line into header block and body.
     *
     * @return array{string, string}
     */
    public static function split(string $raw): array
    {
        if (preg_match('/\r?\n\r?\n/', $raw, $m, PREG_OFFSET_CAPTURE) === 1) {
            $at = (int) $m[0][1];

            return [substr($raw, 0, $at), substr($raw, $at + strlen($m[0][0]))];
        }

        return [$raw, ''];
    }

    private function part(string $raw, string $prefix, int $depth): MimePart
    {
        $this->parts++;
        [$headerBlock, $body] = self::split($raw);
        $headers = MailHeaders::parse($headerBlock);
        $contentType = (string) ($headers->first('content-type') ?? 'text/plain');
        $type = strtolower(trim(explode(';', $contentType, 2)[0]));
        if (preg_match('#^[a-z0-9!\#$&^_.+-]+/[a-z0-9!\#$&^_.+-]+$#', $type) !== 1) {
            $type = 'text/plain';
        }
        $params = MimeHeaderValue::params($contentType);
        $boundary = $params['boundary'] ?? '';
        $isMultipart = str_starts_with($type, 'multipart/') && $boundary !== '' && $depth < self::MAX_DEPTH;
        $part = new MimePart($prefix === '' ? ($isMultipart ? '' : '1') : $prefix, $headers, $type, $params, $isMultipart ? '' : $body);
        if (! $isMultipart) {
            return $part;
        }
        $index = 0;
        foreach ($this->bodies($body, $boundary) as $childRaw) {
            if ($this->parts >= self::MAX_PARTS) {
                break;
            }
            $index++;
            $childId = $prefix === '' ? (string) $index : $prefix.'.'.$index;
            $part->children[] = $this->part($childRaw, $childId, $depth + 1);
        }

        return $part;
    }

    /** @return list<string> */
    private function bodies(string $body, string $boundary): array
    {
        $pattern = '/(?:^|\r?\n)--'.preg_quote($boundary, '/').'(--)?[ \t]*(?:\r?\n|$)/';
        if (preg_match_all($pattern, $body, $matches, PREG_OFFSET_CAPTURE | PREG_SET_ORDER) === 0) {
            return [$body];
        }
        $bodies = [];
        $count = count($matches);
        for ($i = 0; $i < $count; $i++) {
            if (($matches[$i][1][0] ?? '') === '--') {
                break;
            }
            $start = $matches[$i][0][1] + strlen($matches[$i][0][0]);
            $end = $i + 1 < $count ? $matches[$i + 1][0][1] : strlen($body);
            $bodies[] = substr($body, $start, $end - $start);
        }

        return $bodies;
    }
}
