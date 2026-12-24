<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

/**
 * A method registered under one capability that is also callable when only
 * one of these is in `using` (Mailbox/get serves the vendor reply mailbox
 * and RFC 8621 mail accounts, #401).
 */
interface JmapCapabilityAliasesInterface
{
    /** @return list<string> */
    public static function capabilityAliases(): array;
}
