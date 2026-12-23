<?php

declare(strict_types=1);

namespace App\Services\Mail\Sync;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Services\Imap\ImapClient;

/**
 * The scheduled fetch (#401 chunk G, `wgw:mail:fetch` every minute): each
 * account whose turn has come gets its INBOX synced, and its folder list when
 * that is older than {@see MailFreshness::FOLDERS_SECONDS}. A change moves the
 * account's change sequence, and the `mail` push source rings the users who
 * may read it; the app then pulls `*\/changes`. After INBOX, the run spends
 * what is left of the account's slice ({@see SLICE_SECONDS}) on the index:
 * first fills and older pages until every UID of every folder is indexed
 * ({@see MailSyncer::backfill()}), then folders not synced for a while. An
 * account with index work left comes back after {@see BACKFILL_SECONDS}.
 *
 * Calm on purpose: one IMAP login per account per {@see INTERVAL_SECONDS}
 * (plus jitter), at most {@see MAX_ACCOUNTS} accounts and
 * {@see BUDGET_SECONDS} per run. An account that needs attention is skipped
 * until its owner saves or tests it again. No IMAP IDLE.
 */
final class MailFetcher
{
    public const INTERVAL_SECONDS = 120;

    public const RETRY_SECONDS = 60;

    public const MAX_ACCOUNTS = 25;

    public const BUDGET_SECONDS = 45;

    /** Time one account may take in a run (INBOX, then the index fill). */
    public const SLICE_SECONDS = 20;

    /** Next turn of an account whose index is not complete yet. */
    public const BACKFILL_SECONDS = 15;

    public function __construct(
        private readonly MailFreshness $freshness,
        private readonly MailSyncer $syncer,
        private readonly MailImapPool $pool,
    ) {}

    /** @return int accounts fetched */
    public function fetchDue(?int $now = null): int
    {
        $started = microtime(true);
        $now ??= time();
        $fetched = 0;
        $due = MailAccount::query()
            ->where('status', MailAccount::STATUS_OK)
            ->where(fn ($q) => $q->whereNull('next_fetch_at')->orWhere('next_fetch_at', '<=', $now))
            ->orderBy('next_fetch_at')
            ->limit(self::MAX_ACCOUNTS)
            ->get();
        try {
            foreach ($due as $account) {
                if (microtime(true) - $started > self::BUDGET_SECONDS) {
                    break;
                }
                $ok = $this->fetch($account, min($started + self::BUDGET_SECONDS, microtime(true) + self::SLICE_SECONDS));
                // Disconnected (or its user or Team deleted) while this run fetched it: skip it.
                $current = MailAccount::query()->find($account->id);
                if ($current === null) {
                    continue;
                }
                $account = $current;
                $pending = $ok && $this->syncer->unfinished($account)->exists();
                $account->next_fetch_at = time() + match (true) {
                    ! $ok => self::RETRY_SECONDS,
                    $pending => self::BACKFILL_SECONDS,
                    default => self::INTERVAL_SECONDS + random_int(0, 30),
                };
                $account->save();
                $fetched += $ok ? 1 : 0;
            }
        } finally {
            $this->pool->closeAll();
        }

        return $fetched;
    }

    /**
     * Fetch one account now; false when it was busy or the server failed. With a $deadline
     * (microtime) the rest of the time goes to the index fill and stale folders.
     */
    public function fetch(MailAccount $account, ?float $deadline = null): bool
    {
        return $this->freshness->withLock($account, false, function (MailAccount $fresh, ImapClient $client) use ($deadline): void {
            if ($fresh->last_fetched_at === null || $fresh->last_fetched_at < time() - MailFreshness::FOLDERS_SECONDS
                || ! MailMailbox::query()->where('account_id', $fresh->id)->exists()) {
                $this->syncer->syncFolders($fresh, $client);
                $fresh->last_fetched_at = time();
                $fresh->save();
            }
            $inbox = MailMailbox::query()->where('account_id', $fresh->id)->where('role', 'inbox')->first();
            if ($inbox !== null) {
                $this->syncer->syncMailbox($fresh, $client, $inbox);
            }
            if ($deadline !== null && ! $this->syncer->backfill($fresh, $client, $deadline)) {
                $this->syncer->refreshStale($fresh, $client, $deadline);
            }
        });
    }
}
