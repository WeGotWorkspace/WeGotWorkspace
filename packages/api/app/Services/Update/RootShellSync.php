<?php

declare(strict_types=1);

namespace App\Services\Update;

use App\Support\AppPaths;
use App\Support\AppVersion;
use App\Support\WgwInstallConfig;
use Illuminate\Support\Facades\Log;

/**
 * Keeps the app shell at the web root in step with the installed release.
 *
 * A ZIP install serves `index.html`, `sw.js` and `workbox-*.js` from beside
 * index.php, and Apache answers them without PHP. Updaters before 0.1.138
 * never replaced them, so after an update browsers kept the old service
 * worker for good. The update to the first release with a fixed updater is
 * still run by the old one, so this closes that hop: the first request the
 * new code serves copies the files from `packages/apps/shell/dist` (the same
 * bytes the build puts at the root), `sw.js` last.
 *
 * A marker with the synced VERSION keeps later requests to one small file
 * read. Never throws. A failed sync stops at the first file it cannot write,
 * so `sw.js` (last) never points at a shell that was not replaced; the marker
 * records the failure and the sync is retried at most once an hour, so a web
 * root PHP cannot write does not log on every request.
 */
final class RootShellSync
{
    private const MARKER = 'updates/root-shell.json';

    private const RETRY_AFTER_SECONDS = 3600;

    public function __construct(
        private WgwInstallConfig $install,
        private AppVersion $version,
        private UpdateStateStore $store,
        private AppPaths $paths,
    ) {}

    public function syncIfStale(): void
    {
        try {
            // Before the install nothing may be written: the data directory
            // is not settled yet and could land in the document root (#1803).
            if ($this->install->installChannel() === 'docker' || ! $this->installFinished()) {
                return;
            }
            $version = $this->version->current();
            if ($version === '' || ! $this->due($version)) {
                return;
            }
            $root = rtrim($this->install->installRoot(), '/');
            $source = $root.'/packages/apps/shell/dist';
            if (! is_file($source.'/sw.js') || ! is_file($root.'/index.php')) {
                return;
            }
            if ($this->store->isLocked()) {
                // An update is swapping files; the next request after it syncs.
                return;
            }
            $synced = $this->sync($source, $root);
            $this->writeMarker($version, $synced);
        } catch (\Throwable $e) {
            Log::warning('Could not sync the app shell at the web root.', ['exception' => $e]);
        }
    }

    /**
     * @return bool True when every file at the root now matches the source.
     */
    private function sync(string $source, string $root): bool
    {
        $workbox = glob($source.'/workbox-*.js');
        $workbox = is_array($workbox) ? array_map('basename', $workbox) : [];
        $files = ['index.html', ...$workbox, 'sw.js'];

        foreach ($files as $file) {
            if (is_file($source.'/'.$file) && ! $this->copyIfChanged($source.'/'.$file, $root.'/'.$file)) {
                return false;
            }
        }
        // Same rule as the updater: only a shell that ships workbox files
        // says which root ones are stale.
        if ($workbox === []) {
            return true;
        }

        $installed = glob($root.'/workbox-*.js');
        foreach (is_array($installed) ? $installed : [] as $path) {
            if (! in_array(basename($path), $workbox, true)) {
                @unlink($path);
            }
        }

        return true;
    }

    private function copyIfChanged(string $from, string $to): bool
    {
        $want = hash_file('sha256', $from);
        if (is_string($want) && is_file($to) && hash_file('sha256', $to) === $want) {
            return true;
        }
        $tmp = $to.'.sync-'.bin2hex(random_bytes(4));
        if (! @copy($from, $tmp)) {
            @unlink($tmp);
            Log::warning('Could not write '.$to.' while syncing the app shell.');

            return false;
        }
        @chmod($tmp, 0644);
        if (! @rename($tmp, $to)) {
            @unlink($tmp);
            Log::warning('Could not replace '.$to.' while syncing the app shell.');

            return false;
        }

        return true;
    }

    private function installFinished(): bool
    {
        return is_file($this->paths->lockFile()) || $this->paths->runtimeInstallReady();
    }

    private function due(string $version): bool
    {
        $raw = @file_get_contents($this->store->absolutePath(self::MARKER));
        $marker = is_string($raw) ? json_decode($raw, true) : null;
        if (! is_array($marker) || ($marker['version'] ?? null) !== $version) {
            return true;
        }
        if (($marker['synced'] ?? true) === true) {
            return false;
        }
        $at = is_int($marker['at'] ?? null) ? $marker['at'] : 0;

        return now()->getTimestamp() - $at >= self::RETRY_AFTER_SECONDS;
    }

    private function writeMarker(string $version, bool $synced): void
    {
        $path = $this->store->absolutePath(self::MARKER);
        $dir = dirname($path);
        if (! is_dir($dir) && ! @mkdir($dir, 0775, true) && ! is_dir($dir)) {
            return;
        }
        $marker = $synced ? ['version' => $version] : ['version' => $version, 'synced' => false, 'at' => now()->getTimestamp()];
        @file_put_contents($path, json_encode($marker, JSON_UNESCAPED_SLASHES)."\n", LOCK_EX);
    }
}
