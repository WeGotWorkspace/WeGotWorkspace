<?php

declare(strict_types=1);

namespace App\Services\GoogleMigration\Movers;

/** One data type's mover (#2930). Returns true when the job is done. */
interface GoogleMover
{
    public function step(MoveStep $step): bool;
}
