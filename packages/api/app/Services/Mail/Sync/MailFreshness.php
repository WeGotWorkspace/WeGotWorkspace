<?php

declare(strict_types=1);

namespace App\Services\Mail\Sync;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapException;
use App\Services\Mail\MailAccountStore;
use Illuminate\Contracts\Cache\LockTimeoutException;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;

/**
 * Keeps an account's index fresh enough for a request: the folder list on
 * first use and then every FOLDERS_SECONDS, an opened folder when its last
 * fetch is older than MAILBOX_SECONDS (the "user opened it" fetch), and
 * older pages on demand. One writer per account at a time (cache lock); a
 * request that finds the lock taken serves the index as it is.
 *
 * A refused login marks the account "needs attention"; other IMAP failures
 * leave the index as it was. Either way the request goes on.
 */
class MailFreshness
{
    public const MAILBOX_SECONDS = 30;

    public const FOLDERS_SECONDS = 600;

    private const LOCK_SECONDS = 120;

    public function __construct(
        private readonly MailSyncer $syncer,
        private readonly MailImapPool $pool,
        private readonly MailAccountStore $store,
    ) {}

    /** Folder list (and INBOX on the very first use). */
    public function ensureFolders(MailAccount $account): void
    {
        $hasFolders = MailMailbox::query()->where('account_id', $account->id)->exists();
        $stale = $account->last_fetched_at === null || $account->last_fetched_at < time() - self::FOLDERS_SECONDS;
        if ($hasFolders && ! $stale) {
            return;
        }
        $this->withLock($account, ! $hasFolders, function (MailAccount $fresh, ImapClient $client) use ($hasFolders): void {
            $this->syncer->syncFolders($fresh, $client);
            if (! $hasFolders) {
                $inbox = MailMailbox::query()->where('account_id', $fresh->id)->where('role', 'inbox')->first();
                if ($inbox !== null) {
                    $this->syncer->syncMailbox($fresh, $client, $inbox);
                }
            }
            $fresh->last_fetched_at = time();
            $fresh->save();
        });
    }

    /** Time an account-wide answer may spend on first fills; the scheduled fetch does the rest. */
    private const ACCOUNT_FILL_SECONDS = 8;

    /**
     * An answer about the whole account (a thread, a query without inMailbox) needs every
     * folder indexed once: folders never filled get their first fill, for ACCOUNT_FILL_SECONDS
     * at most; folders left over are filled by the scheduled fetch ({@see MailSyncer::backfill()}).
     * Of the filled ones only INBOX, Sent, Drafts and $alsoMailboxIds (the folders of the threads
     * asked for) are brought up to date, each skipped when synced in the last MAILBOX_SECONDS: resyncing
     * every folder (Trash, Junk…) on each call would make opening a thread slow.
     *
     * @param  list<int>  $alsoMailboxIds
     */
    public function ensureAccount(MailAccount $account, array $alsoMailboxIds = []): void
    {
        $this->ensureFolders($account);
        $mailboxes = MailMailbox::query()->where('account_id', $account->id)
            ->where(fn ($query) => $query->whereNull('synced_at')->orWhereIn('role', ['inbox', 'sent', 'drafts'])->orWhereIn('id', $alsoMailboxIds))
            ->orderBy('sort_order')->get();
        $until = microtime(true) + self::ACCOUNT_FILL_SECONDS;
        $always = ['inbox' => true, 'sent' => true, 'drafts' => true];
        foreach ($mailboxes as $mailbox) {
            $asked = isset($always[$mailbox->role ?? '']) || in_array($mailbox->id, $alsoMailboxIds, true);
            if (! $asked && microtime(true) >= $until) {
                continue;
            }
            $this->ensureMailbox($account, $mailbox);
        }
    }

    public function ensureMailbox(MailAccount $account, MailMailbox $mailbox): void
    {
        if ($mailbox->synced_at !== null && $mailbox->synced_at >= time() - self::MAILBOX_SECONDS) {
            return;
        }
        $this->withLock($account, $mailbox->synced_at === null, function (MailAccount $fresh, ImapClient $client) use ($mailbox): void {
            $this->syncer->syncMailbox($fresh, $client, $mailbox->refresh());
        });
    }

    /** Index one older page of $mailbox; false when nothing more could be loaded. */
    public function loadOlder(MailAccount $account, MailMailbox $mailbox): bool
    {
        $added = false;
        $this->withLock($account, true, function (MailAccount $fresh, ImapClient $client) use ($mailbox, &$added): void {
            $box = $mailbox->refresh();
            $before = $box->fully_indexed;
            $added = $this->syncer->loadOlder($fresh, $client, $box) > 0 || ($box->fully_indexed && ! $before);
        });

        return $added;
    }

    /**
     * A write the user asked for (#401 chunk F): waits for the account's lock
     * and lets IMAP errors through, so the /set call can report them. An
     * account that needs attention refuses writes.
     *
     * @template T
     *
     * @param  callable(MailAccount, ImapClient): T  $work
     * @return T
     */
    public function write(MailAccount $account, callable $work): mixed
    {
        if ($account->status !== MailAccount::STATUS_OK) {
            throw new ImapException(ImapException::AUTH_FAILED, 'The mail account needs attention.');
        }
        $lock = Cache::lock('mail-sync:'.$account->id, self::LOCK_SECONDS);
        try {
            $lock->block(30);
        } catch (LockTimeoutException) {
            throw new ImapException(ImapException::CONNECT_FAILED, 'The mail account is busy.');
        }
        try {
            $fresh = $account->refresh();

            return $work($fresh, $this->pool->client($fresh));
        } catch (ImapException $exception) {
            $this->pool->forget($account);
            if ($exception->errorCode === ImapException::AUTH_FAILED) {
                $this->store->markNeedsAttention($account, ImapException::AUTH_FAILED);
            }
            Log::warning('Mail write failed.', ['account' => $account->id, 'code' => $exception->errorCode]);
            throw $exception;
        } finally {
            $lock->release();
        }
    }

    /**
     * A change that lives only in our own tables (snooze, send later): the account's lock, so
     * the change log stays one sequence, but no IMAP session. Works on an account that needs
     * attention too.
     *
     * @template T
     *
     * @param  callable(MailAccount): T  $work
     * @return T
     */
    public function indexWrite(MailAccount $account, callable $work): mixed
    {
        $lock = Cache::lock('mail-sync:'.$account->id, self::LOCK_SECONDS);
        try {
            $lock->block(30);
        } catch (LockTimeoutException) {
            throw new ImapException(ImapException::CONNECT_FAILED, 'The mail account is busy.');
        }
        try {
            return $work($account->refresh());
        } finally {
            $lock->release();
        }
    }

    /**
     * Run $work with the account's lock and IMAP session; the account passed
     * in is re-read under the lock, and copied back to $account afterwards.
     *
     * @param  callable(MailAccount, ImapClient): void  $work
     */
    public function withLock(MailAccount $account, bool $wait, callable $work): bool
    {
        if ($account->status !== MailAccount::STATUS_OK) {
            return false;
        }
        $lock = Cache::lock('mail-sync:'.$account->id, self::LOCK_SECONDS);
        try {
            if (! ($wait ? $lock->block(15) : $lock->get())) {
                return false;
            }
        } catch (LockTimeoutException) {
            return false;
        }
        try {
            $fresh = $account->refresh();
            $work($fresh, $this->pool->client($fresh));

            return true;
        } catch (ImapException $exception) {
            $this->pool->forget($account);
            if ($exception->errorCode === ImapException::AUTH_FAILED) {
                $this->store->markNeedsAttention($account, ImapException::AUTH_FAILED);
            }
            Log::warning('Mail fetch failed.', ['account' => $account->id, 'code' => $exception->errorCode]);

            return false;
        } finally {
            $lock->release();
        }
    }
}
