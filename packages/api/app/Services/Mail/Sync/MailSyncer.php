<?php

declare(strict_types=1);

namespace App\Services\Mail\Sync;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Models\MailMessage;
use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapException;
use App\Services\Imap\ImapFolder;
use App\Services\Imap\ImapMailboxStatus;
use App\Services\Imap\ImapMessageMeta;
use App\Services\Imap\ImapNamespace;
use App\Services\Mail\Index\MailChangeLog;
use App\Services\Mail\Index\MailKeywords;
use App\Services\Mail\Index\MailMessageIndexer;
use App\Services\Mail\Index\MailThreading;
use Illuminate\Database\Eloquent\Builder;

/**
 * Brings the index of one account in line with its IMAP server: the folder
 * list, and per folder new, flag-changed and expunged messages. The first
 * fill of a folder indexes the newest FIRST_FILL messages; older ones are
 * indexed in pages, on demand ({@see loadOlder()}) and by the scheduled
 * fetch ({@see backfill()}) until every UID of every folder is in the index.
 * The caller holds the account's sync lock.
 */
class MailSyncer
{
    public const FIRST_FILL = 500;

    public const OLDER_BATCH = 500;

    /** Without CONDSTORE, flags are compared for this many newest messages. */
    private const FLAG_WINDOW = 2000;

    /** A SEARCH answer is one line and a FETCH answer is capped, so a big folder is read in UID ranges of this width. */
    private const UID_RANGE = 20000;

    /** Folders with at most this many messages are searched in one go. */
    private const SEARCH_WHOLE = 20000;

    /** STATUS calls in one folder sync; the rest get their counts when they are synced. */
    private const MAX_STATUS_PER_SYNC = 200;

    /** Folders (other than INBOX) older than this are brought up to date by the scheduled fetch. */
    public const STALE_FOLDER_SECONDS = 900;

    public function __construct(
        private readonly MailChangeLog $log,
        private readonly MailMessageIndexer $indexer,
        private readonly MailThreading $threading,
    ) {}

    /** @return bool whether anything changed */
    public function syncFolders(MailAccount $account, ImapClient $client): bool
    {
        $before = $account->state_seq;
        $folders = $client->folders(true);
        $namespace = $client->namespaces()->personal($folders[0]->delimiter ?? null);
        $existing = MailMailbox::query()->where('account_id', $account->id)->get()->keyBy('name_hash');
        $detected = [];
        foreach ($folders as $folder) {
            $detected[$folder->name] = $folder->role;
        }
        // A folder the person chose for a role wins over the flags and names (MailFolderRoles).
        $roles = MailFolderRoles::resolve($detected, MailFolderRoles::chosen($account));
        $seen = [];
        $order = 0;
        foreach ($folders as $folder) {
            $hash = sha1($folder->name);
            $seen[$hash] = true;
            $order++;
            $mailbox = $existing[$hash] ?? null;
            $values = [
                'name' => mb_substr($this->displayName($folder, $namespace), 0, 255),
                'role' => $roles[$folder->name] ?? null,
                'detected_role' => $folder->role,
                'sort_order' => $folder->role === 'inbox' ? 0 : $order,
            ];
            if ($mailbox === null) {
                $mailbox = MailMailbox::query()->create(['account_id' => $account->id, 'imap_name' => $folder->name, 'name_hash' => $hash] + $values);
                $existing[$hash] = $mailbox;
                $this->log->record($account, MailChangeLog::MAILBOX, $mailbox->id, MailChangeLog::CREATED);

                continue;
            }
            $mailbox->fill($values);
            if ($mailbox->isDirty()) {
                $mailbox->save();
                $this->log->record($account, MailChangeLog::MAILBOX, $mailbox->id, MailChangeLog::UPDATED);
            }
        }
        // Parents: the folder whose full name is this one's minus the last segment.
        foreach ($folders as $folder) {
            $mailbox = $existing[sha1($folder->name)];
            $segments = $namespace->segments($folder->name);
            $parentId = null;
            if (count($segments) > 1 && $folder->name !== 'INBOX') {
                $parentName = $this->parentName($folder, $namespace, $segments);
                $parentId = $parentName !== null ? ($existing[sha1($parentName)]->id ?? null) : null;
            }
            if ($mailbox->parent_id !== $parentId) {
                $mailbox->parent_id = $parentId;
                $mailbox->save();
                $this->log->record($account, MailChangeLog::MAILBOX, $mailbox->id, MailChangeLog::UPDATED);
            }
        }
        foreach ($existing as $hash => $mailbox) {
            if (! isset($seen[$hash])) {
                $this->destroyMailbox($account, $mailbox);
            }
        }
        $this->countFolders($account, $client, $existing, $seen);

        return $account->state_seq !== $before;
    }

    /**
     * Every listed folder gets its counts from STATUS, so a folder nobody opened (or Sent
     * after a send) is right without indexing it. A change is recorded as a Mailbox update.
     *
     * @param  iterable<string, MailMailbox>  $mailboxes
     * @param  array<string, true>  $seen
     */
    private function countFolders(MailAccount $account, ImapClient $client, iterable $mailboxes, array $seen): void
    {
        $asked = 0;
        foreach ($mailboxes as $hash => $mailbox) {
            if (! isset($seen[$hash]) || $asked >= self::MAX_STATUS_PER_SYNC) {
                continue;
            }
            $asked++;
            try {
                $status = $client->status($mailbox->imap_name);
            } catch (ImapException $exception) {
                if ($exception->errorCode !== ImapException::FOLDER_MISSING) {
                    throw $exception;
                }

                continue;
            }
            $mailbox->total_emails = $status['messages'];
            $mailbox->unread_emails = $status['unseen'];
            if ($mailbox->isDirty()) {
                $mailbox->save();
                $this->log->record($account, MailChangeLog::MAILBOX, $mailbox->id, MailChangeLog::UPDATED);
            }
        }
    }

    /** @return bool whether anything changed */
    public function syncMailbox(MailAccount $account, ImapClient $client, MailMailbox $mailbox): bool
    {
        $before = $account->state_seq;
        $status = $client->select($mailbox->imap_name, true);
        if ($mailbox->uidvalidity !== null && $mailbox->uidvalidity !== $status->uidValidity) {
            // Every old id of this folder is gone; the folder fills again.
            $this->destroyMessages($account, MailMessage::query()->where('mailbox_id', $mailbox->id)->get());
            $mailbox->lowest_indexed_uid = null;
            $mailbox->fully_indexed = false;
            $mailbox->highest_modseq = null;
        }
        $mailbox->uidvalidity = $status->uidValidity;
        $serverUids = $status->exists > 0 ? $this->searchAll($client, $status->exists, $status->uidNext, 'ALL') : [];
        $known = MailMessage::query()->where('mailbox_id', $mailbox->id)->pluck('uid', 'id')->all();
        $serverSet = array_flip($serverUids);
        $gone = [];
        foreach ($known as $id => $uid) {
            if (! isset($serverSet[$uid])) {
                $gone[] = $id;
            }
        }
        if ($gone !== []) {
            $this->destroyMessages($account, MailMessage::query()->whereIn('id', $gone)->get());
        }
        $knownSet = array_flip(array_values($known));
        if ($mailbox->lowest_indexed_uid === null) {
            $new = array_slice($serverUids, -self::FIRST_FILL);
            $mailbox->lowest_indexed_uid = $new[0] ?? ($status->uidNext ?? 1);
            $mailbox->fully_indexed = count($serverUids) <= self::FIRST_FILL;
        } else {
            $lowest = $mailbox->lowest_indexed_uid;
            $new = array_values(array_filter($serverUids, static fn (int $uid): bool => $uid >= $lowest && ! isset($knownSet[$uid])));
        }
        if ($new !== []) {
            $this->indexer->index($account, $client, $mailbox, $new);
        }
        $this->syncFlags($account, $client, $mailbox, $status, $knownSet);
        $mailbox->highest_modseq = $status->highestModSeq;
        $mailbox->uidnext = $status->uidNext;
        $this->updateCounts($account, $client, $mailbox, $status);
        $mailbox->synced_at = time();
        $mailbox->save();

        return $account->state_seq !== $before;
    }

    /**
     * Index the next older batch of a large folder (paging past the indexed part).
     *
     * @return int rows added
     */
    public function loadOlder(MailAccount $account, ImapClient $client, MailMailbox $mailbox): int
    {
        if ($mailbox->fully_indexed || $mailbox->lowest_indexed_uid === null) {
            return 0;
        }
        $client->select($mailbox->imap_name, true);
        $below = $mailbox->lowest_indexed_uid - 1;
        // Ranges from the top down, until a page and one more are found or UID 1 is reached.
        $older = [];
        for ($to = $below; $to >= 1 && count($older) <= self::OLDER_BATCH; $to -= self::UID_RANGE) {
            $from = max(1, $to - self::UID_RANGE + 1);
            $found = array_values(array_filter(
                $client->searchUids('UID '.$from.':'.$to),
                static fn (int $uid): bool => $uid >= $from && $uid <= $to,
            ));
            $older = [...$found, ...$older];
        }
        $batch = array_slice($older, -self::OLDER_BATCH);
        $added = $batch !== [] ? $this->indexer->index($account, $client, $mailbox, $batch) : 0;
        $mailbox->lowest_indexed_uid = $batch[0] ?? 1;
        $mailbox->fully_indexed = count($older) <= self::OLDER_BATCH;
        $mailbox->save();

        return $added;
    }

    /**
     * Index work the scheduled fetch does in the background until $deadline (microtime):
     * first fills of folders never synced, then older pages of folders not fully indexed,
     * INBOX first and then in folder order. Pages are loaded until the deadline, so a
     * large mailbox fills over a few runs instead of one long request. A folder the
     * server lists but refuses to open is marked as attempted (see markRefused()).
     *
     * @return bool whether work is left for a next run
     */
    public function backfill(MailAccount $account, ImapClient $client, float $deadline): bool
    {
        foreach ($this->unfinished($account)->get() as $mailbox) {
            try {
                if ($mailbox->synced_at === null) {
                    if (microtime(true) >= $deadline) {
                        return true;
                    }
                    $this->syncMailbox($account, $client, $mailbox);
                }
                while (! $mailbox->fully_indexed) {
                    if (microtime(true) >= $deadline) {
                        return true;
                    }
                    $this->loadOlder($account, $client, $mailbox);
                }
            } catch (ImapException $exception) {
                if ($exception->errorCode !== ImapException::FOLDER_MISSING) {
                    throw $exception;
                }
                $this->markRefused($mailbox);
            }
        }

        return $this->unfinished($account)->exists();
    }

    /**
     * Bring folders other than INBOX up to date (new, flag-changed and expunged messages)
     * when their last sync is older than STALE_FOLDER_SECONDS, oldest first, until $deadline.
     */
    public function refreshStale(MailAccount $account, ImapClient $client, float $deadline): void
    {
        $stale = MailMailbox::query()->where('account_id', $account->id)
            ->whereNotNull('synced_at')->where('synced_at', '<', time() - self::STALE_FOLDER_SECONDS)
            ->where(fn ($query) => $query->whereNull('role')->orWhere('role', '!=', 'inbox'))
            ->orderBy('synced_at')->get();
        foreach ($stale as $mailbox) {
            if (microtime(true) >= $deadline) {
                return;
            }
            try {
                $this->syncMailbox($account, $client, $mailbox);
            } catch (ImapException $exception) {
                if ($exception->errorCode !== ImapException::FOLDER_MISSING) {
                    throw $exception;
                }
            }
        }
    }

    /**
     * A folder whose SELECT fails stops counting as unfinished, so it cannot hold the account
     * on the background pace. The next sync of it (refreshStale() or opening it) starts over;
     * a folder that is really gone leaves with the next folder list.
     */
    private function markRefused(MailMailbox $mailbox): void
    {
        $mailbox->synced_at = time();
        $mailbox->fully_indexed = true;
        $mailbox->lowest_indexed_uid = null;
        $mailbox->save();
    }

    /** @return Builder<MailMailbox> folders with index work left */
    public function unfinished(MailAccount $account): Builder
    {
        return MailMailbox::query()->where('account_id', $account->id)
            ->where(fn ($query) => $query->whereNull('synced_at')->orWhere('fully_indexed', false))
            ->orderBy('sort_order')->orderBy('id');
    }

    /** @param  array<int, int>  $knownSet  uid => index, before this sync's additions */
    private function syncFlags(MailAccount $account, ImapClient $client, MailMailbox $mailbox, ImapMailboxStatus $status, array $knownSet): void
    {
        if ($knownSet === []) {
            return;
        }
        if ($status->highestModSeq !== null && $mailbox->highest_modseq !== null) {
            if ($status->highestModSeq <= $mailbox->highest_modseq) {
                return;
            }
            foreach ($this->uidRanges($status->uidNext) as $range) {
                // Rows are changed per range, so a long catch-up keeps what it has done.
                $this->applyFlags($account, $mailbox, $client->fetchMeta($range, [], $mailbox->highest_modseq)->messages);
            }

            return;
        } else {
            $uids = array_keys($knownSet);
            sort($uids);
            $window = array_slice($uids, -self::FLAG_WINDOW);
            $changed = $client->fetchMeta(($window[0] ?? 1).':*')->messages;
        }
        $this->applyFlags($account, $mailbox, $changed);
    }

    /** @param  array<int, ImapMessageMeta>  $changed  uid => meta */
    private function applyFlags(MailAccount $account, MailMailbox $mailbox, array $changed): void
    {
        if ($changed === []) {
            return;
        }
        $rows = MailMessage::query()->where('mailbox_id', $mailbox->id)->whereIn('uid', array_keys($changed))->get();
        foreach ($rows as $row) {
            $meta = $changed[$row->uid];
            $keywords = json_encode(MailKeywords::fromFlags($meta->flags), JSON_THROW_ON_ERROR);
            if ($keywords !== $row->keywords) {
                $row->keywords = $keywords;
                $row->modseq = $meta->modSeq;
                $row->save();
                $this->log->record($account, MailChangeLog::EMAIL, $row->id, MailChangeLog::UPDATED);
            }
        }
    }

    /**
     * UIDs matching $criteria, in ascending order. A big folder is searched in UID ranges,
     * so no answer passes the line cap of the connection.
     *
     * @return list<int>
     */
    private function searchAll(ImapClient $client, int $exists, ?int $uidNext, string $criteria): array
    {
        if ($exists <= self::SEARCH_WHOLE || $uidNext === null) {
            return $client->searchUids($criteria);
        }
        $uids = [];
        foreach ($this->uidRanges($uidNext) as $range) {
            foreach ($client->searchUids('UID '.$range.' '.$criteria) as $uid) {
                $uids[] = $uid;
            }
        }

        return $uids;
    }

    /** @return list<string> UID sets covering 1 up to the next UID of a folder, or `1:*` when it is not known */
    private function uidRanges(?int $uidNext): array
    {
        if ($uidNext === null) {
            return ['1:*'];
        }
        $ranges = [];
        for ($from = 1; $from < $uidNext; $from += self::UID_RANGE) {
            $ranges[] = $from.':'.min($uidNext - 1, $from + self::UID_RANGE - 1);
        }

        return $ranges === [] ? ['1:*'] : $ranges;
    }

    private function updateCounts(MailAccount $account, ImapClient $client, MailMailbox $mailbox, ImapMailboxStatus $status): void
    {
        $unread = $status->exists > 0 ? count($this->searchAll($client, $status->exists, $status->uidNext, 'UNSEEN UNDELETED')) : 0;
        if ($mailbox->total_emails !== $status->exists || $mailbox->unread_emails !== $unread) {
            $mailbox->total_emails = $status->exists;
            $mailbox->unread_emails = $unread;
            $mailbox->save();
            $this->log->record($account, MailChangeLog::MAILBOX, $mailbox->id, MailChangeLog::UPDATED);
        }
    }

    /** @param  iterable<MailMessage>  $rows */
    public function destroyMessages(MailAccount $account, iterable $rows): void
    {
        $threads = [];
        foreach ($rows as $row) {
            $threads[$row->thread_id] = true;
            $row->delete();
            $this->log->record($account, MailChangeLog::EMAIL, $row->id, MailChangeLog::DESTROYED);
        }
        foreach (array_keys($threads) as $threadId) {
            $this->threading->touch($account, $threadId);
        }
    }

    private function destroyMailbox(MailAccount $account, MailMailbox $mailbox): void
    {
        $this->destroyMessages($account, MailMessage::query()->where('mailbox_id', $mailbox->id)->get());
        $mailbox->delete();
        $this->log->record($account, MailChangeLog::MAILBOX, $mailbox->id, MailChangeLog::DESTROYED);
    }

    private function displayName(ImapFolder $folder, ImapNamespace $namespace): string
    {
        if ($folder->name === 'INBOX') {
            return 'Inbox';
        }
        $segments = $namespace->segments($folder->name);
        $last = (string) end($segments);

        return $last !== '' ? $last : $folder->name;
    }

    /** @param  list<string>  $segments */
    private function parentName(ImapFolder $folder, ImapNamespace $namespace, array $segments): ?string
    {
        $delimiter = $folder->delimiter ?? $namespace->delimiter;
        if ($delimiter === null || $delimiter === '') {
            return null;
        }
        $cut = strrpos($folder->name, $delimiter);
        if ($cut === false) {
            return null;
        }
        $parent = substr($folder->name, 0, $cut);

        // `INBOX.Sent` on Cyrus: the namespace root INBOX is shown as its own top-level mailbox, not a parent.
        return $parent === rtrim($namespace->prefix, $delimiter) && strcasecmp($parent, 'INBOX') === 0 ? null : $parent;
    }
}
