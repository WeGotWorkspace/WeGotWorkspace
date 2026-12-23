<?php

declare(strict_types=1);

namespace App\Services\Mail\Sync;

use App\Models\MailAccount;
use App\Services\Imap\ImapClient;
use App\Services\Mail\MailImapSessions;

/**
 * At most one IMAP session per account for the length of one request or one
 * scheduler run, opened on first use and logged out at the end (#401 spec,
 * Connections). Bound as a scoped service.
 */
class MailImapPool
{
    /** @var array<int, ImapClient> */
    private array $open = [];

    public function __construct(private readonly MailImapSessions $sessions) {}

    public function client(MailAccount $account): ImapClient
    {
        return $this->open[$account->id] ??= $this->sessions->open($account);
    }

    public function forget(MailAccount $account): void
    {
        $client = $this->open[$account->id] ?? null;
        unset($this->open[$account->id]);
        $client?->close();
    }

    public function closeAll(): void
    {
        foreach ($this->open as $client) {
            $client->logout();
        }
        $this->open = [];
    }

    public function __destruct()
    {
        $this->closeAll();
    }
}
