<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

/**
 * A method that also serves accounts other than the caller's username
 * account (the mail accounts of #401). The dispatcher asks it before it
 * answers `accountNotFound` for an accountId that is not the username.
 */
interface JmapForeignAccountMethodInterface
{
    public function acceptsAccount(string $username, string $accountId): bool;
}
