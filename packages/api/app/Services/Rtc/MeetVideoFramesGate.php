<?php

declare(strict_types=1);

namespace App\Services\Rtc;

use App\Support\AppVersion;
use App\Support\ReleaseVersion;

/**
 * Whether Meet passes video on as encoded frames (#2630). Not an admin setting:
 * the installed build decides. Edge builds and development builds get frames;
 * beta and stable releases get them once {@see self::RELEASED} is true (#2640).
 *
 * Bound in AppServiceProvider from {@see AppVersion} and the app environment.
 */
final class MeetVideoFramesGate
{
    /** Flipped by #2640 once the edge-build gate passes. */
    public const RELEASED = false;

    public function __construct(
        private string $installedVersion,
        private bool $localEnvironment,
        private bool $released = self::RELEASED,
    ) {}

    /**
     * Frames are served on an edge build (`X.Y.Z-edge.N`), on a development build
     * (APP_ENV local, or no VERSION file at all), or everywhere once released.
     */
    public function enabled(): bool
    {
        return $this->released
            || $this->localEnvironment
            || ReleaseVersion::isEdgeBuild($this->installedVersion)
            || $this->installedVersion === AppVersion::DEVELOPMENT;
    }
}
