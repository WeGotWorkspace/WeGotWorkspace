<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\ServesMailAccounts;
use App\Services\Mail\Jmap\MailJmapAccounts;

/**
 * Email/queryChanges on a mail account (#401): never calculable, the client
 * runs the query again (Email/query answers canCalculateChanges false).
 */
final class EmailQueryChangesMethod implements JmapForeignAccountMethodInterface, JmapMethodInterface
{
    use ServesMailAccounts;

    public function __construct(private readonly MailJmapAccounts $mailAccounts) {}

    public static function name(): string
    {
        return 'Email/queryChanges';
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
        $this->mailAccounts->account($username, $args);

        throw new JmapMethodException('cannotCalculateChanges');
    }
}
