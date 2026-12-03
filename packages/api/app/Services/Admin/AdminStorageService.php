<?php

declare(strict_types=1);

namespace App\Services\Admin;

use App\Models\JmapFileNode;
use App\Storage\WgwStorage;

/**
 * Drive storage by kind, read from the FileNode index (`jmap_file_nodes`): no disk walk.
 * A kind comes from the file extension; anything unlisted counts as "other".
 */
final class AdminStorageService
{
    /** @var array<string, list<string>> kind => extensions (lowercase, no dot) */
    public const KINDS = [
        'images' => ['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'avif', 'bmp', 'tif', 'tiff', 'svg', 'raw', 'cr2', 'nef', 'dng'],
        'video' => ['mp4', 'mov', 'm4v', 'avi', 'mkv', 'webm', 'wmv', 'mpg', 'mpeg'],
        'documents' => ['pdf', 'doc', 'docx', 'odt', 'rtf', 'txt', 'md', 'markdown', 'pages', 'ppt', 'pptx', 'odp', 'key', 'epub'],
        'spreadsheets' => ['xls', 'xlsx', 'ods', 'csv', 'ycsv', 'tsv', 'numbers'],
    ];

    public function __construct(private WgwStorage $storage) {}

    /**
     * @return array{usedBytes: int, fileCount: int, diskFreeBytes: int|null, kinds: list<array{kind: string, fileCount: int, bytes: int}>}
     */
    public function snapshot(): array
    {
        $bindings = [];
        $selects = ['COUNT(*) AS total_files', 'COALESCE(SUM(size_bytes), 0) AS total_bytes'];
        foreach (self::KINDS as $kind => $extensions) {
            $cases = [];
            foreach ($extensions as $extension) {
                $cases[] = 'LOWER(name) LIKE ?';
                $bindings[] = '%.'.$extension;
            }
            $when = implode(' OR ', $cases);
            $selects[] = "SUM(CASE WHEN {$when} THEN 1 ELSE 0 END) AS {$kind}_files";
            $selects[] = "COALESCE(SUM(CASE WHEN {$when} THEN size_bytes ELSE 0 END), 0) AS {$kind}_bytes";
            // The bindings repeat once per CASE: `when` is used twice above.
            array_push($bindings, ...array_slice($bindings, -count($extensions)));
        }

        $row = JmapFileNode::query()
            ->where('is_dir', false)
            ->whereNull('deleted_at')
            ->selectRaw(implode(', ', $selects), $bindings)
            ->toBase()
            ->first();

        $totalFiles = (int) ($row->total_files ?? 0);
        $totalBytes = (int) ($row->total_bytes ?? 0);

        $kinds = [];
        $knownFiles = 0;
        $knownBytes = 0;
        foreach (array_keys(self::KINDS) as $kind) {
            $files = (int) ($row->{$kind.'_files'} ?? 0);
            $bytes = (int) ($row->{$kind.'_bytes'} ?? 0);
            $knownFiles += $files;
            $knownBytes += $bytes;
            $kinds[] = ['kind' => $kind, 'fileCount' => $files, 'bytes' => $bytes];
        }
        $kinds[] = [
            'kind' => 'other',
            'fileCount' => max(0, $totalFiles - $knownFiles),
            'bytes' => max(0, $totalBytes - $knownBytes),
        ];

        return [
            'usedBytes' => $totalBytes,
            'fileCount' => $totalFiles,
            'diskFreeBytes' => $this->diskFreeBytes(),
            'kinds' => $kinds,
        ];
    }

    private function diskFreeBytes(): ?int
    {
        if (! function_exists('disk_free_space')) {
            return null;
        }
        try {
            $free = @disk_free_space($this->storage->files()->path('.'));
        } catch (\Throwable) {
            return null;
        }

        return $free === false ? null : (int) $free;
    }
}
