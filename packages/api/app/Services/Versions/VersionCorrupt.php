<?php

declare(strict_types=1);

namespace App\Services\Versions;

/** A version could not be rebuilt, or its hash does not match: `version_corrupt`, never wrong text. */
final class VersionCorrupt extends \RuntimeException {}
