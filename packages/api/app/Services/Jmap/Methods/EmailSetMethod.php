<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ServesMailAccounts;
use App\Services\Mail\Jmap\MailJmapAccounts;
use App\Services\Mail\Write\MailEmailSet;

/** Email/set (RFC 8621 §4.6) on a mail account (#401); see {@see MailEmailSet}. */
final class EmailSetMethod implements JmapForeignAccountMethodInterface, JmapMethodInterface
{
    use ServesMailAccounts;

    public function __construct(
        private readonly MailJmapAccounts $mailAccounts,
        private readonly MailEmailSet $set,
    ) {}

    public static function name(): string
    {
        return 'Email/set';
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
        return $this->set->run($username, $this->mailAccounts->account($username, $args), $args);
    }
}
