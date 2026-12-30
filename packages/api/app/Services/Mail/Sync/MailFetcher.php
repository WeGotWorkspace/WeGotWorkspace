<?php

declare(strict_types=1);

namespace App\Services\Mail\Sync;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Services\Imap\ImapClient;
use App\Services\Mail\Index\MailPreviewRepair;
use Illuminate\Support\Facades\Log;

/**
 * The scheduled fetch (#401 chunk G, `wgw:mail:fetch` every minute): each
 * account whose turn has come gets its INBOX synced, and its folder list when
 * that is older than {@see MailFreshness::FOLDERS_SECONDS}. A change moves the
 * account's change sequence, and the `mail` push source rings the users who
 * may read it; the app then pulls `*\/changes`. Once every due account's
 * INBOX is synced, the run spends what is left of its budget, one slice
 * ({@see SLICE_SECONDS}) per account, on the index:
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
        private readonly MailPreviewRepair $previews,
    ) {}

    /**
     * INBOX (and the folder list) of every due account first, so new mail never waits
     * behind an index fill; what is left of the run's budget then goes to the index
     * work, one slice per account.
     *
     * @return int accounts fetched
     */
    public function fetchDue(?int $now = null, float $budget = self::BUDGET_SECONDS, float $slice = self::SLICE_SECONDS): int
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
            $synced = [];
            foreach ($due as $account) {
                if (microtime(true) - $started > $budget) {
                    break;
                }
                try {
                    if ($this->fetch($account)) {
                        $synced[] = $account;
                        $fetched++;

                        continue;
                    }
                } catch (\Throwable $e) {
                    // One account's failure (a message the index cannot take) must not stop the others.
                    Log::warning('Mail fetch crashed.', ['account' => $account->id, 'exception' => $e::class]);
                }
                $this->schedule($account, self::RETRY_SECONDS);
            }
            foreach ($synced as $account) {
                try {
                    if (microtime(true) - $started < $budget) {
                        $this->fill($account, min($started + $budget, microtime(true) + $slice));
                    }
                    $current = MailAccount::query()->find($account->id);
                    if ($current === null) {
                        continue;
                    }
                    $this->schedule($current, $this->syncer->unfinished($current)->exists() || $this->previews->pending($current)
                        ? self::BACKFILL_SECONDS
                        : self::INTERVAL_SECONDS + random_int(0, 30));
                } catch (\Throwable $e) {
                    Log::warning('Mail index fill crashed.', ['account' => $account->id, 'exception' => $e::class]);
                    $this->schedule($account, self::RETRY_SECONDS);
                }
            }
        } finally {
            $this->pool->closeAll();
        }

        return $fetched;
    }

    private function schedule(MailAccount $account, int $seconds): void
    {
        // Disconnected (or its user or Team deleted) while this run fetched it: skip it.
        $current = MailAccount::query()->find($account->id);
        if ($current === null) {
            return;
        }
        $current->next_fetch_at = time() + $seconds;
        $current->save();
    }

    /** Spend the time until $deadline (microtime) on the index of one account. */
    private function fill(MailAccount $account, float $deadline): void
    {
        $this->freshness->withLock($account, false, function (MailAccount $fresh, ImapClient $client) use ($deadline): void {
            if (! $this->syncer->backfill($fresh, $client, $deadline)) {
                $this->syncer->refreshStale($fresh, $client, $deadline);
            }
            // Previews marked to be made again (#401), with what is left of the slice.
            if (microtime(true) < $deadline) {
                $this->previews->fill($fresh, $client, $deadline);
            }
        });
    }

    /**
     * Fetch one account now (folder list when due, then INBOX); false when it was busy or
     * the server failed.
     */
    public function fetch(MailAccount $account): bool
    {
        return $this->freshness->withLock($account, false, function (MailAccount $fresh, ImapClient $client): void {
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
        });
    }
}
