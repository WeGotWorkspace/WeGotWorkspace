<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;
use App\Services\Mail\Signatures\MailSignatureStore;

/**
 * MailSignature/get (urn:wgw:jmap:mail-signatures, #401): the caller's own signatures, in
 * their order (`sortOrder`). `accountIds` names only mailboxes the caller uses now. There is
 * no way to read another user's signatures, on a Team mailbox either.
 */
final class MailSignatureGetMethod implements JmapMethodInterface
{
    use HandlesGetArguments;

    public function __construct(private readonly MailSignatureStore $signatures) {}

    public static function name(): string
    {
        return 'MailSignature/get';
    }

    public static function capability(): string
    {
        return JmapCapabilities::MAIL_SIGNATURES;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $ids = $this->requestedIds($args);
        $all = $this->signatures->list($username);
        $list = $all;
        $notFound = [];
        if ($ids !== null) {
            $byId = array_column($all, null, 'id');
            $list = [];
            foreach ($ids as $id) {
                if (isset($byId[$id])) {
                    $list[] = $byId[$id];
                } else {
                    $notFound[] = $id;
                }
            }
        }

        return [
            'accountId' => $username,
            'state' => $this->signatures->state($username),
            'list' => $this->projectProperties($list, $args),
            'notFound' => $notFound,
        ];
    }
}
