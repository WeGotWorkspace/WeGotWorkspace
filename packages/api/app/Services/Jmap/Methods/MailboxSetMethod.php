<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ServesMailAccounts;
use App\Services\Mail\Jmap\MailJmapAccounts;
use App\Services\Mail\Write\MailMailboxSet;

/** Mailbox/set (RFC 8621 §2.5) on a mail account (#401); see {@see MailMailboxSet}. */
final class MailboxSetMethod implements JmapForeignAccountMethodInterface, JmapMethodInterface
{
    use ServesMailAccounts;

    public function __construct(
        private readonly MailJmapAccounts $mailAccounts,
        private readonly MailMailboxSet $set,
    ) {}

    public static function name(): string
    {
        return 'Mailbox/set';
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
        return $this->set->run($this->mailAccounts->account($username, $args), $args);
    }
}
