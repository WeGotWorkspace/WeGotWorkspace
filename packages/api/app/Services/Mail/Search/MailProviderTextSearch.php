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
     * All texts of one query share one lock and one deadline.
     *
     * @param  list<string>  $texts
     * @param  list<MailMailbox>  $mailboxes
     * @return array{hits: array<string, list<int>>, complete: bool} per text, the index row ids whose message the provider found
     */
    public function search(MailAccount $account, array $texts, array $mailboxes): array
    {
        $ids = array_map(static fn (MailMailbox $mailbox): int => $mailbox->id, $mailboxes);
        sort($ids);
        $key = static fn (MailAccount $at, string $text): string => 'mail-search:'.$at->id.':'.$at->state_seq.':'.hash('sha256', $text."\0".implode(',', $ids));
        $hits = [];
        $complete = true;
        $todo = [];
        foreach ($texts as $text) {
            $cached = Cache::get($key($account, $text));
            if (is_array($cached) && isset($cached['uids'], $cached['complete'])) {
                $hits[$text] = $this->rows($cached['uids']);
                $complete = $complete && (bool) $cached['complete'];
            } else {
                $todo[] = $text;
            }
        }
        if ($todo === []) {
            return ['hits' => $hits, 'complete' => $complete];
        }
        /** @var array<string, array<int, list<int>>> $uids text => mailbox row id => UIDs */
        $uids = [];
        /** @var array<string, bool> $done text => every folder searched completely */
        $done = array_fill_keys($todo, false);
        $ran = $this->freshness->withLock($account, true, function (MailAccount $fresh, ImapClient $client) use ($todo, $mailboxes, &$uids, &$done): void {
            $done = $this->searchFolders($fresh, $client, $todo, $mailboxes, $uids);
        });
        $account->refresh();
        foreach ($todo as $text) {
            $textComplete = $ran && ($done[$text] ?? false);
            if ($textComplete) {
                // Keyed by the state after indexing the hits, so the next page finds it.
                Cache::put($key($account, $text), ['uids' => $uids[$text] ?? [], 'complete' => true], self::CACHE_SECONDS);
            }
            $hits[$text] = $this->rows($uids[$text] ?? []);
            $complete = $complete && $textComplete;
        }

        return ['hits' => $hits, 'complete' => $complete];
    }

    /**
     * @param  list<string>  $texts
     * @param  list<MailMailbox>  $mailboxes
     * @param  array<string, array<int, list<int>>>  $uids
     * @return array<string, bool> per text, whether every folder was searched completely
     */
    private function searchFolders(MailAccount $account, ImapClient $client, array $texts, array $mailboxes, array &$uids): array
    {
        $deadline = microtime(true) + self::SEARCH_SECONDS;
        $complete = array_fill_keys($texts, true);
        foreach ($mailboxes as $mailbox) {
            $selected = false;
            foreach ($texts as $text) {
                if (microtime(true) >= $deadline) {
                    Log::info('Mail search stopped at its time limit.', ['account' => $account->id]);

                    // Whatever the deadline skipped counts as incomplete, for every text.
                    return array_fill_keys($texts, false);
                }
                try {
                    if (! $selected) {
                        $client->select($mailbox->imap_name, true);
                        $selected = true;
                    }
                    $found = $client->searchTextUids($text);
                } catch (ImapException $exception) {
                    if (! in_array($exception->errorCode, [ImapException::PROTOCOL_ERROR, ImapException::FOLDER_MISSING], true)) {
                        throw $exception;
                    }
                    // This folder refused (no such folder now, or no search there): the others go on.
                    Log::info('Mail search skipped a folder.', ['account' => $account->id, 'mailbox' => $mailbox->id]);
                    $complete[$text] = false;
                    if (! $selected) {
                        // The folder cannot be opened: no text can be searched in it.
                        foreach ($texts as $other) {
                            $complete[$other] = false;
                        }

                        break;
                    }

                    continue;
                }
                if (count($found) > self::MAX_HITS_PER_FOLDER) {
                    $complete[$text] = false;
                    $found = array_slice($found, -self::MAX_HITS_PER_FOLDER);
                }
                if ($found === []) {
                    continue;
                }
                $known = MailMessage::query()->where('mailbox_id', $mailbox->id)->whereIn('uid', $found)->pluck('uid')->all();
                $missing = array_values(array_diff($found, array_map('intval', $known)));
                if ($missing !== []) {
                    $this->indexer->index($account, $client, $mailbox, array_slice($missing, -self::MAX_INDEX_PER_FOLDER));
                    $complete[$text] = $complete[$text] && count($missing) <= self::MAX_INDEX_PER_FOLDER;
                }
                $uids[$text][$mailbox->id] = $found;
            }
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
