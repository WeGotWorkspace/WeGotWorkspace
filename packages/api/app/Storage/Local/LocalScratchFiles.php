<?php

declare(strict_types=1);

namespace App\Storage\Local;

/**
 * Local scratch files for work that needs real paths (a zip being unpacked, a
 * SQLite file being opened). Under Storage/Local so the greenfield guard's
 * raw-file exemption stays in one place; only used for private temp job
 * folders, never for user content.
 */
final class LocalScratchFiles
{
    /**
     * Copies a stream to $dest, stopping when more than $maxBytes would be
     * written. Returns the bytes written, or null (and removes the partial
     * file) when the cap was passed.
     *
     * @param  resource  $source
     */
    public static function copyCapped($source, string $dest, int $maxBytes): ?int
    {
        $dir = dirname($dest);
        if (! is_dir($dir) && ! mkdir($dir, 0700, true) && ! is_dir($dir)) {
            throw new \RuntimeException('Could not prepare a folder.');
        }
        $out = fopen($dest, 'wb');
        if ($out === false) {
            throw new \RuntimeException('Could not open a file for writing.');
        }
        $bytes = 0;
        try {
            while (! feof($source)) {
                $chunk = fread($source, 1_048_576);
                if ($chunk === false) {
                    throw new \RuntimeException('Could not read the source.');
                }
                $bytes += strlen($chunk);
                if ($bytes > $maxBytes) {
                    fclose($out);
                    @unlink($dest);

                    return null;
                }
                fwrite($out, $chunk);
            }
        } finally {
            if (is_resource($out)) {
                fclose($out);
            }
        }

        return $bytes;
    }

    public static function read(string $path): ?string
    {
        $bytes = is_file($path) ? file_get_contents($path) : false;

        return $bytes === false ? null : $bytes;
    }

    /** @return array<string, mixed> */
    public static function readJson(string $path): array
    {
        $data = json_decode((string) self::read($path), true);

        return is_array($data) ? $data : [];
    }

    /** @param array<string, mixed> $data */
    public static function writeJson(string $path, array $data): void
    {
        file_put_contents($path, json_encode($data, JSON_THROW_ON_ERROR), LOCK_EX);
    }
}
