<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Mail\Index\MailChangeLog;
use App\Services\Mail\Jmap\MailJmapIds;

/** Mailbox/changes (RFC 8621) on a mail account (#401). */
final class MailboxChangesMethod extends MailChangesMethod
{
    public static function name(): string
    {
        return 'Mailbox/changes';
    }

    protected function type(): string
    {
        return MailChangeLog::MAILBOX;
    }

    protected function prefix(): string
    {
        return MailJmapIds::MAILBOX;
    }

    public function handle(string $username, array $args): array
    {
        $changes = parent::handle($username, $args);
        // Counts change with flags; the client refetches all properties.
        $changes['updatedProperties'] = null;

        return $changes;
    }
}
