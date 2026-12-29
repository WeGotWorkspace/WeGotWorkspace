<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Mail\Index\MailChangeLog;
use App\Services\Mail\Jmap\MailJmapIds;

/** Thread/changes (RFC 8621) on a mail account (#401). */
final class ThreadChangesMethod extends MailChangesMethod
{
    public static function name(): string
    {
        return 'Thread/changes';
    }

    protected function type(): string
    {
        return MailChangeLog::THREAD;
    }

    protected function prefix(): string
    {
        return MailJmapIds::THREAD;
    }
}
