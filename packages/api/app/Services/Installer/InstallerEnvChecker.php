<?php

declare(strict_types=1);

namespace App\Services\Installer;

use App\Support\AppPaths;
use App\Support\WgwEnvLocation;

final class InstallerEnvChecker
{
    public const MIN_PHP = '8.3.0';

    /** Driver for checks run before the database is chosen: either PDO driver will do. */
    public const ANY_DRIVER = 'any';

    public function __construct(
        private AppPaths $paths,
        private InstallerWindow $window,
    ) {}

    /**
     * @param  string  $dbDriver  `sqlite`, `mysql`, or {@see self::ANY_DRIVER} before the Database step
     * @return list<array{ok: bool, label: string, detail: string, optional?: bool}>
     */
    public function checkAll(string $dbDriver): array
    {
        $checks = [$this->phpVersion()];
        foreach (['pdo', 'dom', 'mbstring', 'json', 'ctype', 'iconv', 'simplexml', 'openssl'] as $ext) {
            $checks[] = $this->extension($ext);
        }
        $checks[] = $dbDriver === self::ANY_DRIVER
            ? $this->anyDatabaseDriver()
            : $this->extension($dbDriver === 'mysql' ? 'pdo_mysql' : 'pdo_sqlite');
        $checks[] = $this->writable($this->paths->dataDir());
        $checks[] = $this->installWindow();
        $this->paths->ensureDataDirWebDeny();
        $checks[] = $this->writable($this->paths->configDir());
        foreach ($this->apiRuntimeChecks($this->paths->installRoot()) as $check) {
            $checks[] = $check;
        }

        return $checks;
    }

    /**
     * @return list<array{ok: bool, label: string, detail: string}>
     */
    private function apiRuntimeChecks(string $installRoot): array
    {
        $apiRoot = rtrim(str_replace('\\', '/', $installRoot), '/').'/packages/api';
        if (! is_file($apiRoot.'/vendor/autoload.php')) {
            return [];
        }

        $checks = [];
        $env = WgwEnvLocation::envFile($apiRoot);
        $example = $apiRoot.'/.env.example';
        if (is_file($env)) {
            $checks[] = [
                'ok' => is_readable($env),
                'label' => 'Laravel API environment',
                'detail' => is_readable($env) ? 'packages/api/.env present' : 'packages/api/.env is not readable',
            ];
        } elseif (is_file($example)) {
            $checks[] = [
                'ok' => is_writable($apiRoot),
                'label' => 'Laravel API environment',
                'detail' => 'Will create packages/api/.env on install (from .env.example)',
            ];
        } else {
            $checks[] = [
                'ok' => false,
                'label' => 'Laravel API environment',
                'detail' => 'Missing packages/api/.env.example in the deploy package',
            ];
        }

        $checks[] = $this->writable(storage_path());
        $checks[] = $this->writable($apiRoot.'/bootstrap/cache');

        return $checks;
    }

    /**
     * @param  list<array{ok: bool, label: string, detail: string, optional?: bool}>  $checks
     */
    public function allPassed(array $checks): bool
    {
        foreach ($checks as $check) {
            if (! $check['ok'] && ! ($check['optional'] ?? false)) {
                return false;
            }
        }

        return true;
    }

    /**
     * @return array{ok: bool, label: string, detail: string}
     */
    private function phpVersion(): array
    {
        $ok = version_compare(PHP_VERSION, self::MIN_PHP, '>=');

        return [
            'ok' => $ok,
            'label' => 'PHP version',
            'detail' => $ok ? PHP_VERSION : PHP_VERSION.' (need '.self::MIN_PHP.' or newer)',
        ];
    }

    /**
     * Until the Database step is done nobody has chosen a database (the
     * wizard sends `mysql` as a placeholder), so a host with only pdo_sqlite
     * must not fail the requirements. The Database step checks the driver it
     * gets ({@see self::missingDriverMessage()}). When the database comes
     * from the env, or once it is chosen, check that driver.
     */
    public function driverToCheck(string $step, string $driver, bool $databaseFromEnv): string
    {
        if (! $databaseFromEnv && in_array($step, ['welcome', 'requirements', 'database'], true)) {
            return self::ANY_DRIVER;
        }

        return $driver;
    }

    /**
     * Why the chosen database cannot be used on this PHP, or null when it can.
     */
    public function missingDriverMessage(string $dbDriver): ?string
    {
        $extension = $dbDriver === 'mysql' ? 'pdo_mysql' : 'pdo_sqlite';
        if (extension_loaded($extension)) {
            return null;
        }
        $other = $dbDriver === 'mysql' ? 'SQLite' : 'MySQL / MariaDB';

        return 'This server\'s PHP has no '.$extension.' extension. Choose '.$other
            .' instead, or ask your host to enable '.$extension.'.';
    }

    /**
     * A host with only one of the PDO drivers can still install: the
     * Database step then offers the one it has.
     *
     * @return array{ok: bool, label: string, detail: string}
     */
    private function anyDatabaseDriver(): array
    {
        $loaded = array_values(array_filter(
            ['pdo_sqlite', 'pdo_mysql'],
            static fn (string $name): bool => extension_loaded($name),
        ));

        return [
            'ok' => $loaded !== [],
            'label' => 'Database driver (pdo_sqlite or pdo_mysql)',
            'detail' => $loaded !== [] ? 'Loaded: '.implode(', ', $loaded) : 'Missing',
        ];
    }

    /**
     * @return array{ok: bool, label: string, detail: string}
     */
    private function extension(string $name): array
    {
        $ok = extension_loaded($name);

        return [
            'ok' => $ok,
            'label' => 'Extension: '.$name,
            'detail' => $ok ? 'Loaded' : 'Missing',
        ];
    }

    /**
     * @return array{ok: bool, label: string, detail: string}
     */
    private function installWindow(): array
    {
        $ok = $this->window->canRecord();
        $path = $this->window->stampPath();

        return [
            'ok' => $ok,
            'label' => 'Installer window',
            'detail' => $ok
                ? 'Can record when the installer was opened'
                : 'Cannot write '.$path.' — adjust permissions for the web server user',
        ];
    }

    /**
     * @return array{ok: bool, label: string, detail: string}
     */
    private function writable(string $path): array
    {
        if (! is_dir($path)) {
            @mkdir($path, 0775, true);
        }
        $ok = is_dir($path) && is_writable($path);

        return [
            'ok' => $ok,
            'label' => 'Writable: '.$path,
            'detail' => $ok ? 'Yes' : 'No — adjust permissions for the web server user',
        ];
    }
}
