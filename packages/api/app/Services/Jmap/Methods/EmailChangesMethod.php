<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Mail\Index\MailChangeLog;
use App\Services\Mail\Jmap\MailJmapIds;

/** Email/changes (RFC 8621) on a mail account (#401). */
final class EmailChangesMethod extends MailChangesMethod
{
    public static function name(): string
    {
        return 'Email/changes';
    }

    protected function type(): string
    {
        return MailChangeLog::EMAIL;
    }

    protected function prefix(): string
    {
        return MailJmapIds::EMAIL;
    }
}
