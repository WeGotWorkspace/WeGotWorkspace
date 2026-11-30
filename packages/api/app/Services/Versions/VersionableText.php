<?php

declare(strict_types=1);

namespace App\Services\Versions;

use Illuminate\Contracts\Filesystem\Filesystem;
use League\MimeTypeDetection\ExtensionMimeTypeDetector;

/**
 * Which files are versioned (spec § Which files): valid UTF-8, no NUL byte,
 * and a text extension or MIME type. The content check reads the file once,
 * in chunks, so a large text file never sits in memory whole.
 */
final class VersionableText
{
    private const CHUNK_BYTES = 1_048_576;

    /** Text formats the MIME table does not call text. */
    private const TEXT_EXTENSIONS = [
        'md', 'markdown', 'txt', 'text', 'ycsv', 'csv', 'tsv', 'json', 'jsonl', 'ndjson', 'xml', 'yaml', 'yml',
        'toml', 'ini', 'cfg', 'conf', 'log', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'css', 'scss', 'html', 'htm',
        'svg', 'php', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'swift', 'c', 'h', 'cpp', 'hpp', 'cs', 'sh', 'bash',
        'zsh', 'sql', 'tex', 'bib', 'rst', 'adoc', 'org', 'vcf', 'ics', 'srt', 'vtt', 'env', 'gitignore',
    ];

    /** Non-`text/*` MIME types that are text. */
    private const TEXT_MIME_TYPES = [
        'application/json', 'application/xml', 'application/javascript', 'application/x-javascript',
        'application/yaml', 'application/x-yaml', 'application/toml', 'application/x-sh', 'application/sql',
        'application/x-httpd-php', 'image/svg+xml', 'application/ld+json',
    ];

    public function hasTextName(string $key): bool
    {
        $ext = strtolower(pathinfo($key, PATHINFO_EXTENSION));
        if ($ext === '') {
            return true;
        }
        if (in_array($ext, self::TEXT_EXTENSIONS, true)) {
            return true;
        }
        $mime = (new ExtensionMimeTypeDetector)->detectMimeTypeFromPath($key);
        if ($mime === null) {
            // An unknown extension is decided by the bytes alone.
            return true;
        }

        return str_starts_with($mime, 'text/') || in_array($mime, self::TEXT_MIME_TYPES, true);
    }

    /** Valid UTF-8 without a NUL byte. */
    public static function isTextBytes(string $bytes): bool
    {
        return Utf8TextScan::isTextBytes($bytes);
    }

    /** The whole file, in one pass of chunks. A missing file is not text. */
    public function isTextFile(Filesystem $disk, string $key): bool
    {
        if (! $this->hasTextName($key)) {
            return false;
        }
        $stream = $disk->readStream($key);
        if (! is_resource($stream)) {
            return false;
        }
        try {
            $scan = new Utf8TextScan;
            while (! feof($stream)) {
                $chunk = fread($stream, self::CHUNK_BYTES);
                if ($chunk === false) {
                    return false;
                }
                $scan->feed($chunk);
                if ($scan->failed()) {
                    return false;
                }
            }

            return $scan->isText();
        } finally {
            fclose($stream);
        }
    }
}
