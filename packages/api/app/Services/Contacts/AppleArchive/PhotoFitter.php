<?php

declare(strict_types=1);

namespace App\Services\Contacts\AppleArchive;

/**
 * Fits a photo into the room a card has left. The original bytes are kept when
 * they fit. Otherwise ONLY the photo is reduced (long side 2048 px, high JPEG
 * quality first, then stepwise smaller) until the card fits. A photo is never
 * dropped: when nothing fits, the caller fails the card with a typed reason.
 */
final class PhotoFitter
{
    /** [long side px, JPEG quality] from best to smallest. */
    private const LADDER = [[2048, 92], [2048, 85], [2048, 75], [1600, 85], [1200, 85], [900, 80], [600, 80], [400, 75], [300, 70], [200, 70]];

    private const MAX_PIXELS = 48_000_000;

    /**
     * @return array{bytes: string, mime: string, reduced: bool}|array{error: string}
     */
    public function fit(string $bytes, int $room): array
    {
        $mime = self::mimeOf($bytes);
        if (self::lineSize($bytes) <= $room) {
            return ['bytes' => $bytes, 'mime' => $mime, 'reduced' => false];
        }
        if (! function_exists('imagecreatefromstring')) {
            return ['error' => 'photo_needs_gd'];
        }
        $info = @getimagesizefromstring($bytes);
        if ($info === false || $info[0] * $info[1] > self::MAX_PIXELS) {
            return ['error' => 'photo_unreadable'];
        }
        $image = @imagecreatefromstring($bytes);
        if ($image === false) {
            return ['error' => 'photo_unreadable'];
        }
        try {
            $width = imagesx($image);
            $height = imagesy($image);
            foreach (self::LADDER as [$side, $quality]) {
                $scale = min(1.0, $side / max($width, $height));
                $jpeg = self::encode($image, $width, $height, $scale, $quality);
                if ($jpeg !== null && self::lineSize($jpeg) <= $room) {
                    return ['bytes' => $jpeg, 'mime' => 'image/jpeg', 'reduced' => true];
                }
            }
        } finally {
            unset($image);
        }

        return ['error' => 'photo_too_large'];
    }

    public static function mimeOf(string $bytes): string
    {
        return match (true) {
            str_starts_with($bytes, "\xFF\xD8\xFF") => 'image/jpeg',
            str_starts_with($bytes, "\x89PNG") => 'image/png',
            str_starts_with($bytes, 'GIF8') => 'image/gif',
            substr($bytes, 4, 4) === 'ftyp' => 'image/heic',
            default => 'image/jpeg',
        };
    }

    public static function vcardType(string $mime): string
    {
        return match ($mime) {
            'image/png' => 'PNG',
            'image/gif' => 'GIF',
            'image/heic' => 'HEIC',
            default => 'JPEG',
        };
    }

    /** Bytes the folded PHOTO line takes in the card. */
    public static function lineSize(string $bytes): int
    {
        $b64 = 4 * (int) ceil(strlen($bytes) / 3);
        $line = strlen('PHOTO;ENCODING=b;TYPE=JPEG:') + $b64;

        return $line + (int) (floor(max(0, $line - 75) / 74) + 1) * 3 + 2;
    }

    private static function encode(\GdImage $image, int $width, int $height, float $scale, int $quality): ?string
    {
        $w = max(1, (int) round($width * $scale));
        $h = max(1, (int) round($height * $scale));
        $canvas = imagecreatetruecolor($w, $h);
        if ($canvas === false) {
            return null;
        }
        $white = imagecolorallocate($canvas, 255, 255, 255);
        if ($white !== false) {
            imagefill($canvas, 0, 0, $white);
        }
        imagecopyresampled($canvas, $image, 0, 0, 0, 0, $w, $h, $width, $height);
        ob_start();
        imagejpeg($canvas, null, $quality);
        $out = (string) ob_get_clean();
        unset($canvas);

        return $out === '' ? null : $out;
    }
}
