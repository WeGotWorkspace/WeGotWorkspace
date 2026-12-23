<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ServesMailAccounts;
use App\Services\Mail\Index\MailChangeLog;
use App\Services\Mail\Jmap\MailJmapAccounts;
use App\Services\Mail\Jmap\MailJmapIds;

/** Mailbox/changes (RFC 8621) on a mail account (#401), from the account's change log. */
final class MailboxChangesMethod implements JmapForeignAccountMethodInterface, JmapMethodInterface
{
    use ServesMailAccounts;

    public function __construct(
        private readonly MailJmapAccounts $mailAccounts,
        private readonly MailChangeLog $log,
    ) {}

    public static function name(): string
    {
        return 'Mailbox/changes';
    }

    public static function capability(): string
    {
        return JmapCapabilities::MAIL_IETF;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $changes = $this->mailChanges($username, $args, MailChangeLog::MAILBOX, MailJmapIds::MAILBOX, $this->log);

        // Counts change with flags; the client refetches all properties.
        $changes['updatedProperties'] = null;

        return $changes;
    }
}
