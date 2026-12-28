<?php

declare(strict_types=1);

namespace App\Services\Update;

/**
 * What a ZIP update needs from the release and from this PHP: the files it
 * must replace beyond packages/, the PHP floor the manifest declares, and a
 * request that is allowed to finish.
 */
final class ReleaseRequirements
{
    /**
     * Files Apache serves without PHP (`.htaccess`: `!-f`) that the release
     * ships outside packages/api and packages/apps. The PWA shell sits beside
     * index.php; if the update leaves it, browsers keep the old service
     * worker forever and fresh ones register a worker whose precache points
     * at deleted assets. sw.js comes last, so a browser that sees the new
     * worker also finds the new shell and assets. packages/.htaccess is the
     * deny file for the package tree (#1279). {@see RootShellSync} repeats
     * the shell part on the first request after an update run by an older
     * updater. The root .htaccess is left alone: it can hold a custom
     * RewriteBase, and WebRootDeny keeps its managed blocks current.
     *
     * @return list<string>
     */
    public static function rootServedPaths(string $releaseRoot): array
    {
        $paths = ['packages/.htaccess', 'index.html'];
        $workbox = glob($releaseRoot.'/workbox-*.js');
        foreach (is_array($workbox) ? $workbox : [] as $file) {
            $paths[] = basename($file);
        }
        $paths[] = 'sw.js';

        return array_values(array_filter(
            $paths,
            static fn (string $relative): bool => file_exists($releaseRoot.'/'.$relative),
        ));
    }

    /**
     * The checked release metadata plus its PHP floor, which apply() needs
     * later and the required-field normalisation drops.
     *
     * @param  array<string, mixed>  $normalized
     * @param  array<string, mixed>  $feed
     * @return array<string, mixed>
     */
    public static function withMinPhp(array $normalized, array $feed): array
    {
        $minPhp = self::minPhp($feed);
        if ($minPhp !== '') {
            $normalized['min_php'] = $minPhp;
        }

        return $normalized;
    }

    /**
     * A failing check row when the checked release needs a newer PHP, so
     * Admin → Updates shows the update as incompatible before anyone presses
     * it. Nothing is added while the host meets the floor.
     *
     * @return array{ok: bool, label: string, detail: string}|null
     */
    public static function phpCheck(mixed $latest): ?array
    {
        $minPhp = self::minPhp($latest);
        if ($minPhp === '' || version_compare(PHP_VERSION, $minPhp, '>=')) {
            return null;
        }

        return [
            'ok' => false,
            'label' => 'PHP for the new release',
            'detail' => 'Needs PHP '.$minPhp.'; this host runs '.PHP_VERSION,
        ];
    }

    /**
     * Refuse a release that needs a newer PHP than this host runs. Without
     * this the first release that raises the floor would install itself and
     * break the site.
     */
    public static function assertHostMeetsPhp(mixed $latest): void
    {
        $minPhp = self::minPhp($latest);
        if ($minPhp !== '' && version_compare(PHP_VERSION, $minPhp, '<')) {
            throw new \InvalidArgumentException(
                'This release needs PHP '.$minPhp.' or newer; this host runs PHP '.PHP_VERSION.'. Upgrade PHP first.'
            );
        }
    }

    /**
     * The whole update runs inside one request: download, extract, backup,
     * file swap, migrations. On shared hosts that easily passes
     * max_execution_time, and a request killed mid-swap leaves a half-copied
     * packages/api. Same guard as {@see PendingSchemaMigrations}.
     */
    public static function letRequestFinish(): void
    {
        @set_time_limit(0);
        @ignore_user_abort(true);
    }

    /**
     * OPcache keeps the old release's compiled files until it next checks
     * timestamps (revalidate_freq, or never with validate_timestamps=0 on some
     * hosts). Drop them after the swap so the next request runs the new code.
     */
    public static function dropCompiledCode(): void
    {
        if (function_exists('opcache_reset')) {
            @opcache_reset();
        }
    }

    private static function minPhp(mixed $metadata): string
    {
        return is_array($metadata) && is_string($metadata['min_php'] ?? null) ? trim($metadata['min_php']) : '';
    }
}
