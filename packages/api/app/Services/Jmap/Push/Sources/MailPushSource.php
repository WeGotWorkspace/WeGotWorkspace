<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;
use App\Services\Mail\MailAccountAccess;

/**
 * Mail (#401): rings when anything in a mail account the user may use changes,
 * whether a scheduled fetch found new mail or a write from another tab. The
 * state is a hash of each usable account's change sequence, the same
 * sequence `Email/changes` reads, so one ring means "pull the mail accounts'
 * /changes". One row per account; nothing from the mail itself.
 */
final class MailPushSource extends AbstractPushSource
{
    public function __construct(private readonly MailAccountAccess $access) {}

    public function name(): string
    {
        return 'mail';
    }

    public function types(): array
    {
        return ['Email'];
    }

    public function capability(): string
    {
        return JmapCapabilities::MAIL_IETF;
    }

    public function state(PushStateContext $context): PushState
    {
        $parts = [];
        foreach ($this->access->usableAccounts($context->username) as $usable) {
            $account = $usable['account'];
            $parts[] = $account->jmap_id.':'.$account->state_seq;
        }

        return PushState::same($parts === [] ? '0' : substr(sha1(implode(';', $parts)), 0, 16));
    }

    public function stateSource(): string
    {
        return '`mail_accounts.state_seq` of the personal and Team mail accounts the user may use';
    }

    public function note(): string
    {
        return 'WGW type for all mail accounts; the client pulls Mailbox/changes and Email/changes per mail account';
    }
}
