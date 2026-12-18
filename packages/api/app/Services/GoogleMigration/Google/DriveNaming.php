<?php

declare(strict_types=1);

namespace App\Services\GoogleMigration\Google;

/**
 * Google Drive allows "/" in names and duplicate names in one folder; a file system does not
 * (#2930). Paths are stable per Google id within one run.
 */
final class DriveNaming
{
    public const FOLDER = 'application/vnd.google-apps.folder';

    public const SHORTCUT = 'application/vnd.google-apps.shortcut';

    /** Native Google types and what they are exported as (decision F: Office formats). */
    public const EXPORTS = [
        'application/vnd.google-apps.document' => ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx'],
        'application/vnd.google-apps.spreadsheet' => ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx'],
        'application/vnd.google-apps.presentation' => ['application/vnd.openxmlformats-officedocument.presentationml.presentation', '.pptx'],
        'application/vnd.google-apps.drawing' => ['image/svg+xml', '.svg'],
    ];

    /**
     * @var array<string, array<string, string>> dir => id => name
     */
    private array $used = [];

    /**
     * @var array<string, string>
     */
    private array $paths = [];

    /**
     * @var array<string, array<string, mixed>>
     */
    private array $byId = [];

    /**
     * @param  list<array<string, mixed>>  $files
     * @param  list<string>  $rootIds  parents that count as the top
     */
    public function __construct(array $files, private readonly array $rootIds, private readonly string $prefix)
    {
        foreach ($files as $f) {
            $this->byId[(string) $f['id']] = $f;
        }
    }

    public static function safe(string $name): string
    {
        $clean = trim(preg_replace('/[\x00-\x1f]/u', '', str_replace(['/', '\\'], '∕', $name)) ?? '');

        return $clean === '' || $clean === '.' || $clean === '..' ? 'Untitled' : $clean;
    }

    /** Path of a file or folder, relative to the target root. Native files get their export extension. */
    public function pathOf(string $id): string
    {
        if (isset($this->paths[$id])) {
            return $this->paths[$id];
        }
        $f = $this->byId[$id];
        $parent = is_array($f['parents'] ?? null) ? (string) ($f['parents'][0] ?? '') : '';
        $base = $parent === '' || in_array($parent, $this->rootIds, true) || ! isset($this->byId[$parent])
            ? $this->prefix
            : $this->pathOf($parent);
        $name = self::safe((string) ($f['name'] ?? ''));
        $ext = self::EXPORTS[(string) ($f['mimeType'] ?? '')][1] ?? '';
        if ($ext !== '' && ! str_ends_with(strtolower($name), $ext)) {
            $name .= $ext;
        }

        return $this->paths[$id] = ltrim($base.'/'.$this->unique($base, $name, $id), '/');
    }

    private function unique(string $dir, string $name, string $id): string
    {
        $this->used[$dir] ??= [];
        if (isset($this->used[$dir][$id])) {
            return $this->used[$dir][$id];
        }
        $taken = array_map('mb_strtolower', array_values($this->used[$dir]));
        $candidate = $name;
        for ($i = 2; in_array(mb_strtolower($candidate), $taken, true); $i++) {
            $dot = strrpos($name, '.');
            $candidate = $dot !== false && $dot > 0
                ? substr($name, 0, $dot)." ({$i})".substr($name, $dot)
                : "{$name} ({$i})";
        }

        return $this->used[$dir][$id] = $candidate;
    }
}
