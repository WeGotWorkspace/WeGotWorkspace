<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ServesMailAccounts;
use App\Services\Mail\Index\MailChangeLog;
use App\Services\Mail\Jmap\MailJmapAccounts;

/** Foo/changes (RFC 8621) on a mail account (#401), from the account's change log. */
abstract class MailChangesMethod implements JmapForeignAccountMethodInterface, JmapMethodInterface
{
    use ServesMailAccounts;

    public function __construct(
        private readonly MailJmapAccounts $mailAccounts,
        private readonly MailChangeLog $log,
    ) {}

    /** The change log's type (MailChangeLog::EMAIL…). */
    abstract protected function type(): string;

    /** The JMAP id prefix of that type (MailJmapIds::EMAIL…). */
    abstract protected function prefix(): string;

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
        return $this->mailChanges($username, $args, $this->type(), $this->prefix(), $this->log);
    }
}
