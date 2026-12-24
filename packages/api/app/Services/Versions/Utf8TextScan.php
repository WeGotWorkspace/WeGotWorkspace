<?php

declare(strict_types=1);

namespace App\Services\Versions;

/**
 * Checks content fed in chunks for valid UTF-8 without a NUL byte, in one
 * pass. A multi-byte sequence split across two chunks is carried over.
 */
final class Utf8TextScan
{
    private string $carry = '';

    private bool $text = true;

    public function feed(string $chunk): void
    {
        if (! $this->text) {
            return;
        }
        $bytes = $this->carry.$chunk;
        $cut = self::completeLength($bytes);
        $this->carry = substr($bytes, $cut);
        if (strlen($this->carry) > 3 || ! self::isTextBytes(substr($bytes, 0, $cut))) {
            $this->text = false;
        }
    }

    /** Already known not to be text: the caller can stop reading. */
    public function failed(): bool
    {
        return ! $this->text;
    }

    /** Call once every chunk is fed. */
    public function isText(): bool
    {
        return $this->text && ($this->carry === '' || self::isTextBytes($this->carry));
    }

    public static function isTextBytes(string $bytes): bool
    {
        return ! str_contains($bytes, "\0") && mb_check_encoding($bytes, 'UTF-8');
    }

    /** Length of the prefix that does not end inside a multi-byte sequence. */
    private static function completeLength(string $bytes): int
    {
        $len = strlen($bytes);
        for ($back = 1; $back <= min(3, $len); $back++) {
            $byte = ord($bytes[$len - $back]);
            if (($byte & 0xC0) !== 0x80) {
                $need = match (true) {
                    $byte >= 0xF0 => 4,
                    $byte >= 0xE0 => 3,
                    $byte >= 0xC0 => 2,
                    default => 1,
                };

                return $need > $back ? $len - $back : $len;
            }
        }

        return $len;
    }
}
