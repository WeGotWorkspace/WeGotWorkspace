<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;
use App\Services\Jmap\Methods\Concerns\ServesMailAccounts;
use App\Services\Mail\Jmap\MailJmapAccounts;
use App\Services\Mail\Signatures\MailSignatureStore;

/**
 * Identity/get (RFC 8621 §6.1) on a mail account (#401): one identity, the
 * account's own name and address. Its `textSignature` and `htmlSignature` are the
 * caller's own first `MailSignature` for this mailbox, read-only: on a Team mailbox each
 * member sees their own. So the state is per caller too; there is no Identity/set.
 */
final class IdentityGetMethod implements JmapForeignAccountMethodInterface, JmapMethodInterface
{
    use HandlesGetArguments;
    use ServesMailAccounts;

    public const ID = 'i1';

    public function __construct(
        private readonly MailJmapAccounts $mailAccounts,
        private readonly MailSignatureStore $signatures,
    ) {}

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
        $signature = $this->signatures->defaultFor($username, $account);
        $text = $signature === null ? '' : $signature->text;
        $identity = [
            'id' => self::ID,
            'name' => $account->display_name,
            'email' => $account->email,
            'replyTo' => null,
            'bcc' => null,
            'textSignature' => $text,
            'htmlSignature' => $text === '' ? '' : nl2br(htmlspecialchars($text, ENT_QUOTES | ENT_SUBSTITUTE | ENT_HTML5, 'UTF-8'), false),
            'mayDelete' => false,
        ];
        $ids = $this->requestedIds($args);
        $list = $ids === null || in_array(self::ID, $ids, true) ? [$identity] : [];

        return [
            'accountId' => $account->jmap_id,
            'state' => 'i'.substr(sha1($account->display_name."\0".$account->email."\0".$text), 0, 12),
            'list' => $this->projectProperties($list, $args),
            'notFound' => array_values(array_filter($ids ?? [], static fn (string $id): bool => $id !== self::ID)),
        ];
    }
}
