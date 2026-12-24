<?php

declare(strict_types=1);

namespace App\Support\Images;

/**
 * The image type its magic bytes say, never what a server claims. SVG is not an image here: it
 * is markup that can run script, so callers that serve outside images refuse it.
 */
final class ImageSniffer
{
    public static function type(string $bytes): ?string
    {
        return match (true) {
            str_starts_with($bytes, "\x89PNG\r\n\x1a\n") => 'image/png',
            str_starts_with($bytes, "\xFF\xD8\xFF") => 'image/jpeg',
            str_starts_with($bytes, 'GIF87a'), str_starts_with($bytes, 'GIF89a') => 'image/gif',
            strlen($bytes) >= 12 && str_starts_with($bytes, 'RIFF') && substr($bytes, 8, 4) === 'WEBP' => 'image/webp',
            str_starts_with($bytes, "\x00\x00\x01\x00") => 'image/x-icon',
            default => null,
        };
    }
}
