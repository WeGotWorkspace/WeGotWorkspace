<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Models\MailMailbox;
use App\Services\Calendars\Imip\ImipMailboxFolders;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;
use App\Services\Jmap\Methods\Concerns\ServesMailAccounts;
use App\Services\Mail\Index\MailChangeLog;
use App\Services\Mail\Jmap\MailJmapAccounts;
use App\Services\Mail\Jmap\MailJmapIds;
use App\Services\Mail\Jmap\MailMailboxView;
use App\Services\Mail\Sync\MailFreshness;

/**
 * Mailbox/get (RFC 8621 §2.1) under vendor urn:wgw:jmap:mail: the folders of
 * the caller's connected IMAP mailbox, read-only. Each call logs in to the
 * mail server once (counted with saving and testing the mailbox), so there is
 * no Mailbox/changes yet: clients compare `state`. Without a connected
 * mailbox the account simply has no Mailboxes.
 */
final class MailboxGetMethod implements JmapCapabilityAliasesInterface, JmapForeignAccountMethodInterface, JmapMethodInterface
{
    use HandlesGetArguments;
    use ServesMailAccounts;

    public function __construct(
        private readonly ImipMailboxFolders $folders,
        private readonly MailJmapAccounts $mailAccounts,
        private readonly MailFreshness $freshness,
    ) {}

    public static function capabilityAliases(): array
    {
        return [JmapCapabilities::MAIL_IETF];
    }

    public static function name(): string
    {
        return 'Mailbox/get';
    }

    public static function capability(): string
    {
        return JmapCapabilities::MAIL;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        if (($args['accountId'] ?? null) !== $username) {
            return $this->mailAccountMailboxes($username, $args);
        }
        $ids = $this->requestedIds($args);
        $mailboxes = $this->folders->forUser($username);
        $notFound = [];
        if ($ids === null) {
            $list = array_values($mailboxes['list']);
            $this->guardGetAllBound($list);
        } else {
            $list = [];
            foreach ($ids as $id) {
                if (isset($mailboxes['list'][$id])) {
                    $list[] = $mailboxes['list'][$id];
                } else {
                    $notFound[] = $id;
                }
            }
        }

        return [
            'accountId' => $username,
            'state' => $mailboxes['state'],
            'list' => $this->projectProperties($list, $args),
            'notFound' => $notFound,
        ];
    }

    /**
     * RFC 8621 Mailbox/get on a mail account (#401): the indexed folders,
     * after fetching the folder list when it is stale.
     *
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function mailAccountMailboxes(string $username, array $args): array
    {
        $account = $this->mailAccounts->account($username, $args);
        $ids = $this->requestedIds($args);
        $this->freshness->ensureFolders($account);
        $rows = MailMailbox::query()->where('account_id', $account->id)->orderBy('sort_order')->get()->keyBy('id');
        $list = [];
        $notFound = [];
        if ($ids === null) {
            $list = array_values($rows->map(MailMailboxView::present(...))->all());
            $this->guardGetAllBound($list);
        } else {
            foreach ($ids as $id) {
                $row = $rows[MailJmapIds::row(MailJmapIds::MAILBOX, $id) ?? 0] ?? null;
                if ($row !== null) {
                    $list[] = MailMailboxView::present($row);
                } else {
                    $notFound[] = $id;
                }
            }
        }

        return [
            'accountId' => $account->jmap_id,
            'state' => MailChangeLog::state($account->refresh()),
            'list' => $this->projectProperties($list, $args),
            'notFound' => $notFound,
        ];
    }
}
