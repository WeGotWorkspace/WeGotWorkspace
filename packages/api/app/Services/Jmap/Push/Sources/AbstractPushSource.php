<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Calendars\CollectionKind;
use App\Services\Jmap\Push\PushStateSource;

/**
 * Defaults of a source: no capability gate, no extra gate, no CalDAV read.
 */
abstract class AbstractPushSource implements PushStateSource
{
    public function capability(): ?string
    {
        return null;
    }

    public function enabled(): bool
    {
        return true;
    }

    public function calDavKind(): ?CollectionKind
    {
        return null;
    }
}
