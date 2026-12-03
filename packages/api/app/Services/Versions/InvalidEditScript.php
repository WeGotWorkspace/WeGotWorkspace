<?php

declare(strict_types=1);

namespace App\Services\Versions;

/** An edit script that is malformed, does not fit its base, or whose output passes the size cap. */
final class InvalidEditScript extends \InvalidArgumentException
{
    public static function tooLarge(): self
    {
        return new self('The script output is larger than the limit.', 1);
    }

    public function isTooLarge(): bool
    {
        return $this->getCode() === 1;
    }
}
