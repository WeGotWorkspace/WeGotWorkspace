<?php

declare(strict_types=1);

namespace App\Services\Update;

final class UpdateRunnerFilesystem
{
    /** Room the space probe writes beyond the biggest copy, for metadata and small writes. */
    private const PROBE_SLACK_BYTES = 32 * 1024 * 1024;

    private const PROBE_CHUNK_BYTES = 1024 * 1024;

    private const SPACE_PROBE_NAME = '.wgw-space-probe';

    private ?string $capturedError = null;

    public function __construct(private readonly HostingQuotaProbe $quota) {}

    /** @param list<string> $paths */
    public function assertApplyCapacity(string $sourceRoot, string $targetRoot, array $paths): void
    {
        $existing = self::collectPathStats($targetRoot, $paths);
        $incoming = self::collectPathStats($sourceRoot, $paths);

        // Each path's new copy is built beside the live one before the swap.
        // Paths go in order, so the peak is the growth of the paths already
        // swapped plus the copy being staged, not the net growth overall.
        $byteGrowth = 0;
        $inodeGrowth = 0;
        $peakBytes = 0;
        $peakInodes = 0;
        foreach ($incoming['perPath'] as $relative => $stats) {
            $old = $existing['perPath'][$relative] ?? ['bytes' => 0, 'inodes' => 0];
            $peakBytes = max($peakBytes, $byteGrowth + $stats['bytes']);
            $peakInodes = max($peakInodes, $inodeGrowth + $stats['inodes']);
            $byteGrowth += $stats['bytes'] - $old['bytes'];
            $inodeGrowth += $stats['inodes'] - $old['inodes'];
        }
        $peakBytes = max($peakBytes, $byteGrowth);
        $peakInodes = max($peakInodes, $inodeGrowth);
        $byteSafetyBuffer = 128 * 1024 * 1024; // Keep headroom for filesystem metadata and runtime overhead.
        $inodeSafetyBuffer = 2048;
        $requiredBytes = $peakBytes + $byteSafetyBuffer;
        $requiredInodes = $peakInodes + $inodeSafetyBuffer;

        $filesystemFreeBytes = self::readFilesystemFreeBytes($targetRoot);
        // Applying is rare and must see the current quota.
        $quota = $this->quota->free();
        $quotaFreeBytes = $quota['bytes'];
        $effectiveFreeBytes = self::minKnownInt($filesystemFreeBytes, $quotaFreeBytes);
        if (is_int($effectiveFreeBytes)) {
            if ($effectiveFreeBytes < $requiredBytes) {
                $sources = [];
                if (is_int($filesystemFreeBytes)) {
                    $sources[] = 'filesystem: '.self::formatByteCount($filesystemFreeBytes);
                }
                if (is_int($quotaFreeBytes)) {
                    $sources[] = 'quota: '.self::formatByteCount($quotaFreeBytes);
                }
                throw new \RuntimeException(
                    'Insufficient free disk space to apply update. '.
                    'Need at least '.self::formatByteCount($requiredBytes).' free (including safety margin), '.
                    'but only '.self::formatByteCount($effectiveFreeBytes).' is available'.(count($sources) > 0 ? ' ('.implode(', ', $sources).')' : '').'. '.
                    'Free space by deleting old backups or temporary files under wgw-content/updates and retry.'
                );
            }
        }

        $filesystemFreeInodes = null;
        if (function_exists('statvfs')) {
            $vfs = @statvfs($targetRoot);
            $freeInodesRaw = is_array($vfs) && isset($vfs['f_favail']) ? $vfs['f_favail'] : null;
            $filesystemFreeInodes = is_int($freeInodesRaw) || is_float($freeInodesRaw) ? max(0, (int) $freeInodesRaw) : null;
        }
        $freeInodes = self::minKnownInt($filesystemFreeInodes, $quota['inodes']);
        if (is_int($freeInodes) && $freeInodes < $requiredInodes) {
            throw new \RuntimeException(
                'Insufficient free inodes to apply update. '.
                'Need at least '.number_format($requiredInodes).' free inodes (including safety margin), '.
                'but only '.number_format($freeInodes).' is available'
                .(is_int($quota['inodes']) ? ' (hosting quota: '.number_format($quota['inodes']).' files left)' : '').'. '.
                'Free inode usage (many small files) and retry.'
            );
        }

        // Not every host shows its quota to `quota` or statvfs. Writing the
        // biggest copy for real, before maintenance mode and before any file
        // is touched, is the one answer every host gives.
        $this->assertSpaceWritable($targetRoot, $peakBytes + self::PROBE_SLACK_BYTES);
    }

    /**
     * Removes a space probe left by a killed run. Apply calls it before the
     * download: a leftover can fill the quota so earlier steps fail first.
     */
    public function removeStaleSpaceProbe(string $dir): void
    {
        @unlink($dir.'/'.self::SPACE_PROBE_NAME);
    }

    /**
     * Writes $bytes to a scratch file in $dir and removes it. Throws when the
     * host refuses: the account quota or the disk is full. A folder that is
     * not writable at all is left to the copy, which names the folder.
     */
    public function assertSpaceWritable(string $dir, int $bytes): void
    {
        if (! is_writable($dir)) {
            return;
        }
        // Fixed name: a probe left by a killed run is removed by the next one.
        $probe = $dir.'/'.self::SPACE_PROBE_NAME;
        $this->removeStaleSpaceProbe($dir);
        $written = 0;
        $reason = '';
        $this->captureErrors(function () use ($probe, $bytes, &$written, &$reason): void {
            $this->clearLastFilesystemError();
            $handle = @fopen($probe, 'xb');
            if ($handle === false) {
                $reason = $this->lastFilesystemError();

                return;
            }
            try {
                // Random bytes: a compressing filesystem would store zeros for free.
                $chunk = random_bytes(self::PROBE_CHUNK_BYTES);
                while ($written < $bytes) {
                    $piece = $bytes - $written >= self::PROBE_CHUNK_BYTES ? $chunk : substr($chunk, 0, $bytes - $written);
                    $count = @fwrite($handle, $piece);
                    if ($count === false || $count < strlen($piece)) {
                        $reason = $this->lastFilesystemError();

                        return;
                    }
                    $written += $count;
                }
                if (! @fflush($handle)) {
                    $reason = $this->lastFilesystemError();
                    $written = 0;
                }
            } finally {
                @fclose($handle);
                @unlink($probe);
            }
        });
        if ($written >= $bytes) {
            return;
        }
        throw new \RuntimeException(
            'Insufficient free disk space to apply update. '.
            'Writing '.self::formatByteCount($bytes).' to the install folder stopped after '.self::formatByteCount($written)
            .($reason !== '' ? ' ('.$reason.')' : '').'. '.
            'The hosting account or disk is full. Free space by deleting old backups or temporary files under wgw-content/updates and retry.'
        );
    }

    /**
     * @param  list<string>  $paths
     * @return array{perPath: array<string, array{bytes: int, inodes: int}>}
     */
    private function collectPathStats(string $root, array $paths): array
    {
        $perPath = [];
        foreach ($paths as $relative) {
            $full = $root.'/'.$relative;
            if (! file_exists($full) && ! is_link($full)) {
                continue;
            }
            $perPath[$relative] = self::pathStats($full);
        }

        return ['perPath' => $perPath];
    }

    /**
     * @return array{bytes: int, inodes: int}
     */
    private function pathStats(string $path): array
    {
        if (is_link($path)) {
            $size = @filesize($path);

            return [
                'bytes' => max(0, (int) ($size === false ? 0 : $size)),
                'inodes' => 1,
            ];
        }
        if (is_file($path)) {
            $size = @filesize($path);

            return [
                'bytes' => max(0, (int) ($size === false ? 0 : $size)),
                'inodes' => 1,
            ];
        }
        if (! is_dir($path)) {
            return ['bytes' => 0, 'inodes' => 0];
        }
        $items = scandir($path);
        if (! is_array($items)) {
            return ['bytes' => 0, 'inodes' => 1];
        }
        $bytes = 0;
        $inodes = 1; // Count the directory itself.
        foreach ($items as $item) {
            if ($item === '.' || $item === '..') {
                continue;
            }
            $child = $path.'/'.$item;
            $childStats = self::pathStats($child);
            $bytes += $childStats['bytes'];
            $inodes += $childStats['inodes'];
        }

        return ['bytes' => max(0, $bytes), 'inodes' => max(0, $inodes)];
    }

    private function formatByteCount(int $bytes): string
    {
        if ($bytes <= 0) {
            return '0 B';
        }
        $units = ['B', 'KB', 'MB', 'GB', 'TB'];
        $value = (float) $bytes;
        $idx = 0;
        while ($value >= 1024 && $idx < count($units) - 1) {
            $value /= 1024;
            $idx++;
        }
        $precision = $value >= 100 || $idx === 0 ? 0 : 1;

        return number_format($value, $precision).' '.$units[$idx];
    }

    /**
     * The checks the admin update page polls. The hosting quota comes from the
     * cache (one `quota` shell per few minutes, #2150), and not at all when
     * `$readQuota` is false (Docker: the container has no hosting quota).
     *
     * @return list<array{ok: bool, label: string, detail: string, status?: string}>
     */
    public function capacityChecks(string $path, bool $readQuota = true): array
    {
        $freeBytes = self::readFilesystemFreeBytes($path);
        $quotaFreeBytes = $readQuota ? $this->quota->cachedFreeBytes() : null;

        $freeInodes = null;
        if (function_exists('statvfs')) {
            $vfs = @statvfs($path);
            $freeInodesRaw = is_array($vfs) && isset($vfs['f_favail']) ? $vfs['f_favail'] : null;
            if (is_int($freeInodesRaw) || is_float($freeInodesRaw)) {
                $freeInodes = max(0, (int) $freeInodesRaw);
            }
        }

        $diskKnown = is_int($freeBytes);
        $diskOk = ! $diskKnown || $freeBytes >= 512 * 1024 * 1024;
        $diskDetail = is_int($freeBytes)
            ? (self::formatByteCount($freeBytes).($diskOk ? '' : ' (low free disk)'))
            : 'Unknown (not detectable on this host)';

        $inodeKnown = is_int($freeInodes);
        $inodeOk = ! $inodeKnown || $freeInodes >= 10000;
        $inodeDetail = is_int($freeInodes)
            ? (number_format($freeInodes).($inodeOk ? '' : ' (low free inodes)'))
            : 'Unknown (not detectable on this host)';

        return [
            [
                'ok' => $diskOk,
                'label' => 'Free disk space',
                'detail' => $diskDetail,
                'status' => $diskKnown ? ($diskOk ? 'ok' : 'fail') : 'unknown',
            ],
            [
                'ok' => ! is_int($quotaFreeBytes) || $quotaFreeBytes >= 512 * 1024 * 1024,
                'label' => 'Hosting quota free space',
                'detail' => is_int($quotaFreeBytes)
                    ? self::formatByteCount($quotaFreeBytes).($quotaFreeBytes >= 512 * 1024 * 1024 ? '' : ' (low quota free space)')
                    : 'Unknown (quota command unavailable on this host)',
                'status' => is_int($quotaFreeBytes)
                    ? ($quotaFreeBytes >= 512 * 1024 * 1024 ? 'ok' : 'fail')
                    : 'unknown',
            ],
            [
                'ok' => $inodeOk,
                'label' => 'Free inodes',
                'detail' => $inodeDetail,
                'status' => $inodeKnown ? ($inodeOk ? 'ok' : 'fail') : 'unknown',
            ],
        ];
    }

    private function readFilesystemFreeBytes(string $path): ?int
    {
        $freeBytesRaw = function_exists('disk_free_space') ? @disk_free_space($path) : false;
        if (! is_float($freeBytesRaw)) {
            return null;
        }

        return max(0, (int) $freeBytesRaw);
    }

    private function minKnownInt(?int $a, ?int $b): ?int
    {
        if (is_int($a) && is_int($b)) {
            return min($a, $b);
        }
        if (is_int($a)) {
            return $a;
        }
        if (is_int($b)) {
            return $b;
        }

        return null;
    }

    /**
     * Runs $operation and keeps the message of each PHP warning it raises,
     * also the ones silenced with `@`. The framework's error handler drops
     * those without a trace, so `error_get_last()` alone reads nothing and a
     * failed copy reached the update log without its reason.
     *
     * @template T
     *
     * @param  callable(): T  $operation
     * @return T
     */
    public function captureErrors(callable $operation): mixed
    {
        $previous = null;
        $previous = set_error_handler(function (int $level, string $message, string $file = '', int $line = 0) use (&$previous): bool {
            $this->capturedError = $message;
            if (! is_callable($previous)) {
                return false;
            }

            return $previous($level, $message, $file, $line) !== false;
        });
        try {
            return $operation();
        } finally {
            restore_error_handler();
        }
    }

    public function clearLastFilesystemError(): void
    {
        $this->capturedError = null;
        error_clear_last();
    }

    /** The reason of the last failed filesystem call, or '' when PHP gave none. */
    public function lastFilesystemError(): string
    {
        $captured = $this->capturedError;
        $this->capturedError = null;
        if ($captured !== null && trim($captured) !== '') {
            return trim($captured);
        }
        $last = error_get_last();

        return is_array($last) ? trim($last['message']) : '';
    }

    public function rmRecursive(string $path): void
    {
        if (is_file($path) || is_link($path)) {
            @unlink($path);

            return;
        }
        if (! is_dir($path)) {
            return;
        }
        $items = scandir($path);
        if (! is_array($items)) {
            return;
        }
        foreach ($items as $item) {
            if ($item === '.' || $item === '..') {
                continue;
            }
            self::rmRecursive($path.'/'.$item);
        }
        @rmdir($path);
    }

    /**
     * @param  array<string, mixed>|null  $latest
     */
}
