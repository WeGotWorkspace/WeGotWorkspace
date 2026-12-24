<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;
use App\Services\Jmap\Methods\Concerns\ServesMailAccounts;
use App\Services\Mail\Jmap\MailJmapAccounts;

/**
 * Identity/get (RFC 8621 §6.1) on a mail account (#401): one identity, the
 * account's own name and address. Signatures are not stored yet.
 */
final class IdentityGetMethod implements JmapForeignAccountMethodInterface, JmapMethodInterface
{
    use HandlesGetArguments;
    use ServesMailAccounts;

    public const ID = 'i1';

    public function __construct(private readonly MailJmapAccounts $mailAccounts) {}

    public static function name(): string
    {
        return 'Identity/get';
    }

    public static function capability(): string
    {
        return JmapCapabilities::SUBMISSION;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $account = $this->mailAccounts->account($username, $args);
        $identity = [
            'id' => self::ID,
            'name' => $account->display_name,
            'email' => $account->email,
            'replyTo' => null,
            'bcc' => null,
            'textSignature' => '',
            'htmlSignature' => '',
            'mayDelete' => false,
        ];
        $ids = $this->requestedIds($args);
        $list = $ids === null || in_array(self::ID, $ids, true) ? [$identity] : [];

        return [
            'accountId' => $account->jmap_id,
            'state' => 'i'.substr(sha1($account->display_name."\0".$account->email), 0, 12),
            'list' => $this->projectProperties($list, $args),
            'notFound' => array_values(array_filter($ids ?? [], static fn (string $id): bool => $id !== self::ID)),
        ];
    }
}
