<?php

declare(strict_types=1);

namespace App\Support;

final class AppVersion
{
    /** What {@see self::current()} returns without a VERSION file: a development checkout. */
    public const DEVELOPMENT = '0.0.0-dev';

    public function __construct(private WgwInstallConfig $install) {}

    public function current(): string
    {
        $candidates = [$this->install->installRoot().'/VERSION'];

        foreach ($candidates as $path) {
            if (! SafePath::isReadable($path)) {
                continue;
            }
            $raw = trim((string) file_get_contents($path));
            if ($raw !== '') {
                return $raw;
            }
        }

        return self::DEVELOPMENT;
    }
}
