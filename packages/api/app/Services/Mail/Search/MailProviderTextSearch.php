<?php

declare(strict_types=1);

namespace App\Services\Mail\Search;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Models\MailMessage;
use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapException;
use App\Services\Mail\Index\MailMessageIndexer;
use App\Services\Mail\Sync\MailFreshness;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;

/**
 * The provider's own search for an Email/query `text` condition (#401): the server index holds
 * subject, addresses and a preview only, so a word deep in a body, or in a folder that is not
 * fully indexed yet, is found by IMAP SEARCH TEXT in each folder. Hits the index does not hold
 * yet are indexed first (newest first, a bounded number per folder), then mapped to index rows.
 *
 * Bounded: SEARCH_SECONDS for all folders together (each IMAP command has its own timeout as
 * well). A folder that refuses the search, a provider that fails or a busy account makes the
 * result incomplete; the caller still answers with what the index found and says so. A result
 * is kept CACHE_SECONDS, so paging through results does not search the provider again.
 */
class MailProviderTextSearch
{
    public const SEARCH_SECONDS = 20;

    /** Hits taken per folder at most (the newest). */
    public const MAX_HITS_PER_FOLDER = 2000;

    /** Hits not in the index yet that one search indexes per folder at most (the newest). */
    public const MAX_INDEX_PER_FOLDER = 200;

    private const CACHE_SECONDS = 120;

    public function __construct(
        private readonly MailFreshness $freshness,
        private readonly MailMessageIndexer $indexer,
    ) {}

    /**
     * @param  list<MailMailbox>  $mailboxes
     * @return array{ids: list<int>, complete: bool} index row ids whose message the provider found
     */
    public function search(MailAccount $account, string $text, array $mailboxes): array
    {
        $ids = array_map(static fn (MailMailbox $mailbox): int => $mailbox->id, $mailboxes);
        sort($ids);
        $key = static fn (MailAccount $at): string => 'mail-search:'.$at->id.':'.$at->state_seq.':'.hash('sha256', $text."\0".implode(',', $ids));
        $cached = Cache::get($key($account));
        if (is_array($cached) && isset($cached['uids'], $cached['complete'])) {
            return ['ids' => $this->rows($cached['uids']), 'complete' => (bool) $cached['complete']];
        }
        /** @var array<int, list<int>> $uids mailbox row id => UIDs */
        $uids = [];
        $complete = false;
        $ran = $this->freshness->withLock($account, true, function (MailAccount $fresh, ImapClient $client) use ($text, $mailboxes, &$uids, &$complete): void {
            $complete = $this->searchFolders($fresh, $client, $text, $mailboxes, $uids);
        });
        $complete = $ran && $complete;
        if ($complete) {
            // Keyed by the state after indexing the hits, so the next page finds it.
            Cache::put($key($account->refresh()), ['uids' => $uids, 'complete' => true], self::CACHE_SECONDS);
        }

        return ['ids' => $this->rows($uids), 'complete' => $complete];
    }

    /**
     * @param  list<MailMailbox>  $mailboxes
     * @param  array<int, list<int>>  $uids
     */
    private function searchFolders(MailAccount $account, ImapClient $client, string $text, array $mailboxes, array &$uids): bool
    {
        $deadline = microtime(true) + self::SEARCH_SECONDS;
        $complete = true;
        foreach ($mailboxes as $mailbox) {
            if (microtime(true) >= $deadline) {
                Log::info('Mail search stopped at its time limit.', ['account' => $account->id]);

                return false;
            }
            try {
                $client->select($mailbox->imap_name, true);
                $found = array_slice($client->searchTextUids($text), -self::MAX_HITS_PER_FOLDER);
            } catch (ImapException $exception) {
                if ($exception->errorCode !== ImapException::PROTOCOL_ERROR) {
                    throw $exception;
                }
                // This folder refused (no such folder now, or no search there): the others go on.
                Log::info('Mail search skipped a folder.', ['account' => $account->id, 'mailbox' => $mailbox->id]);
                $complete = false;

                continue;
            }
            if ($found === []) {
                continue;
            }
            $known = MailMessage::query()->where('mailbox_id', $mailbox->id)->whereIn('uid', $found)->pluck('uid')->all();
            $missing = array_values(array_diff($found, array_map('intval', $known)));
            if ($missing !== []) {
                $this->indexer->index($account, $client, $mailbox, array_slice($missing, -self::MAX_INDEX_PER_FOLDER));
                $complete = $complete && count($missing) <= self::MAX_INDEX_PER_FOLDER;
            }
            $uids[$mailbox->id] = $found;
        }

        return $complete;
    }

    /**
     * @param  array<int|string, mixed>  $uids  mailbox row id => UIDs
     * @return list<int>
     */
    private function rows(array $uids): array
    {
        $ids = [];
        foreach ($uids as $mailboxId => $list) {
            if (! is_array($list) || $list === []) {
                continue;
            }
            foreach (array_chunk($list, 500) as $chunk) {
                array_push($ids, ...array_map('intval', MailMessage::query()->where('mailbox_id', (int) $mailboxId)->whereIn('uid', $chunk)->pluck('id')->all()));
            }
        }

        return $ids;
    }
}
