<?php

declare(strict_types=1);

namespace Tests\Support;

/**
 * Minimal image bytes that `getimagesizefromstring` reads, built without GD
 * (GD is not in our Docker images).
 */
final class LinkPreviewTestImages
{
    /** A PNG of the given size; `$padding` extra bytes make it larger without changing the size. */
    public static function png(int $width, int $height, int $padding = 0): string
    {
        $ihdr = pack('NNCCCCC', $width, $height, 8, 2, 0, 0, 0);
        $data = (string) gzcompress(str_repeat("\0", 16));

        return "\x89PNG\r\n\x1a\n"
            .self::chunk('IHDR', $ihdr)
            .self::chunk('IDAT', $data)
            .($padding > 0 ? self::chunk('tEXt', 'pad'."\0".str_repeat('x', $padding)) : '')
            .self::chunk('IEND', '');
    }

    public static function gif(int $width, int $height): string
    {
        return 'GIF89a'.pack('vv', $width, $height)."\x00\x00\x00".';';
    }

    public static function ico(int $size): string
    {
        $png = self::png($size, $size);
        $byte = $size >= 256 ? 0 : $size;

        return pack('vvv', 0, 1, 1)
            .pack('CCCCvvVV', $byte, $byte, 0, 0, 1, 32, strlen($png), 22)
            .$png;
    }

    public static function svg(): string
    {
        return '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><script>alert(1)</script></svg>';
    }

    /** PNG magic bytes in front of HTML: the magic bytes say PNG, getimagesize disagrees. */
    public static function fakePng(): string
    {
        return "\x89PNG\r\n\x1a\n".'<html><script>alert(1)</script></html>';
    }

    private static function chunk(string $type, string $data): string
    {
        return pack('N', strlen($data)).$type.$data.pack('N', crc32($type.$data));
    }
}
