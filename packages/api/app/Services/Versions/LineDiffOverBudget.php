<?php

declare(strict_types=1);

namespace App\Services\Versions;

/** @internal The diff passed its edit cap or time budget: the caller stores a keyframe. */
final class LineDiffOverBudget extends \RuntimeException {}
