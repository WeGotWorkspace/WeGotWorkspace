<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Models\MailMessage;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;
use App\Services\Jmap\Methods\Concerns\ServesMailAccounts;
use App\Services\Mail\Index\MailChangeLog;
use App\Services\Mail\Jmap\MailJmapAccounts;
use App\Services\Mail\Jmap\MailJmapIds;
use App\Services\Mail\Sync\MailFreshness;

/** Thread/get (RFC 8621 §3.1) on a mail account (#401): Email ids oldest first. */
final class ThreadGetMethod implements JmapForeignAccountMethodInterface, JmapMethodInterface
{
    use HandlesGetArguments;
    use ServesMailAccounts;

    public function __construct(
        private readonly MailJmapAccounts $mailAccounts,
        private readonly MailFreshness $freshness,
    ) {}

    public static function name(): string
    {
        return 'Thread/get';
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
        $account = $this->mailAccounts->account($username, $args);
        $ids = $this->requestedIds($args) ?? [];
        $threadRows = [];
        foreach ($ids as $id) {
            $row = MailJmapIds::row(MailJmapIds::THREAD, $id);
            if ($row !== null) {
                $threadRows[] = $row;
            }
        }
        // A thread spans folders: each folder is indexed at least once, and the folders these
        // threads already live in are brought up to date, before it answers.
        $threadFolders = MailMessage::query()->where('account_id', $account->id)->whereIn('thread_id', $threadRows)
            ->distinct()->pluck('mailbox_id')->all();
        $this->freshness->ensureAccount($account, array_values(array_map('intval', $threadFolders)));
        $emails = [];
        foreach (MailMessage::query()->where('account_id', $account->id)->whereIn('thread_id', $threadRows)
            ->orderBy('received_at')->orderBy('id')->get(['id', 'thread_id']) as $row) {
            $emails[$row->thread_id][] = MailJmapIds::id(MailJmapIds::EMAIL, $row->id);
        }
        $list = [];
        $notFound = [];
        foreach ($ids as $id) {
            $row = MailJmapIds::row(MailJmapIds::THREAD, $id);
            if ($row !== null && isset($emails[$row])) {
                $list[] = ['id' => $id, 'emailIds' => $emails[$row]];
            } else {
                $notFound[] = $id;
            }
        }

        return [
            'accountId' => $account->jmap_id,
            'state' => MailChangeLog::state($account),
            'list' => $this->projectProperties($list, $args),
            'notFound' => $notFound,
        ];
    }
}
