<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Models\MailMessage;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\ServesMailAccounts;
use App\Services\Mail\Index\MailChangeLog;
use App\Services\Mail\Jmap\MailJmapAccounts;
use App\Services\Mail\Jmap\MailJmapIds;
use App\Services\Mail\Search\MailProviderTextSearch;
use App\Services\Mail\Sync\MailFreshness;
use Illuminate\Database\Eloquent\Builder;

/**
 * Email/query (RFC 8621 §4.4) on a mail account (#401), over the server
 * index. A query with `inMailbox` first fetches that folder when it is stale,
 * and paging past the indexed part of a large folder indexes older mail.
 * Text filters search subject, addresses and preview in the index; a `text` condition also
 * asks the provider (IMAP SEARCH TEXT per folder, see MailProviderTextSearch), so a word deep
 * in a body or in a folder that is not fully indexed is found too. When that search could not
 * finish the answer carries `searchIncomplete: true` (WGW extension) with what the index found.
 * Other conditions never reach the provider. Sort: receivedAt.
 */
final class EmailQueryMethod implements JmapForeignAccountMethodInterface, JmapMethodInterface
{
    use ServesMailAccounts;

    private const MAX_LIMIT = 500;

    /** Rows a query considers at most (ids and thread ids only). */
    private const MAX_SCAN = 500_000;

    private const CONDITIONS = ['inMailbox', 'inMailboxOtherThan', 'text', 'from', 'to', 'cc', 'subject', 'hasKeyword', 'notKeyword', 'before', 'after', 'hasAttachment'];

    public function __construct(
        private readonly MailJmapAccounts $mailAccounts,
        private readonly MailFreshness $freshness,
        private readonly MailProviderTextSearch $textSearch,
    ) {}

    public static function name(): string
    {
        return 'Email/query';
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
        $filter = $args['filter'] ?? null;
        if ($filter !== null && ! is_array($filter)) {
            throw new JmapMethodException('invalidArguments', 'filter must be an object or null.');
        }
        // A condition this server cannot apply is refused before any account or IMAP work.
        $this->refuseUnknownConditions($filter, 0);
        $account = $this->mailAccounts->account($username, $args);
        $ascending = $this->ascending($args['sort'] ?? null);
        $position = $args['position'] ?? 0;
        if (! is_int($position)) {
            throw new JmapMethodException('invalidArguments', 'position must be an integer.');
        }
        $limit = $args['limit'] ?? self::MAX_LIMIT;
        if (! is_int($limit) || $limit < 0) {
            throw new JmapMethodException('invalidArguments', 'limit must be a non-negative integer.');
        }
        $limit = min($limit, self::MAX_LIMIT);
        $collapse = ($args['collapseThreads'] ?? false) === true;

        $mailbox = $this->inMailbox($account, $filter);
        $named = $this->namedMailboxes($account, $filter, 0);
        if ($mailbox !== null) {
            $this->freshness->ensureMailbox($account, $mailbox);
        } else {
            $this->freshness->ensureAccount($account);
        }
        foreach ($named as $other) {
            if ($mailbox === null || $other->id !== $mailbox->id) {
                $this->freshness->ensureMailbox($account, $other);
            }
        }
        [$hits, $complete] = $this->providerHits($account, $filter, $named);
        $ids = $this->ids($account, $filter, $ascending, $collapse, $hits);
        $anchor = $args['anchor'] ?? null;
        if ($anchor === null && $mailbox !== null && $position >= 0 && $position + $limit >= count($ids)
            && ! $mailbox->refresh()->fully_indexed && $this->freshness->loadOlder($account, $mailbox)) {
            $ids = $this->ids($account, $filter, $ascending, $collapse, $hits);
        }
        $start = $this->start($ids, $position, $anchor, $args['anchorOffset'] ?? 0);
        $page = array_slice($ids, $start, $limit);
        $response = [
            'accountId' => $account->jmap_id,
            'queryState' => MailChangeLog::state($account->refresh()),
            'canCalculateChanges' => false,
            'position' => $start,
            'ids' => array_map(static fn (int $id): string => MailJmapIds::id(MailJmapIds::EMAIL, $id), $page),
            'limit' => $limit,
        ];
        if (! $complete) {
            $response['searchIncomplete'] = true;
        }
        if (($args['calculateTotal'] ?? false) === true) {
            $response['total'] = $mailbox !== null && ! $mailbox->fully_indexed && ! $collapse && count($filter ?? []) === 1
                ? max(count($ids), $mailbox->total_emails)
                : count($ids);
        }

        return $response;
    }

    /**
     * The provider's hits for each `text` condition, and whether every search finished.
     *
     * @param  array<string, mixed>|null  $filter
     * @param  list<MailMailbox>  $named
     * @return array{array<string, list<int>>, bool}
     */
    private function providerHits(MailAccount $account, ?array $filter, array $named): array
    {
        $texts = array_values(array_unique(array_map(fn (string $text): string => $this->text($text), $this->conditionValues($filter, 'text', 0))));
        if ($texts === []) {
            return [[], true];
        }
        // Narrow to named folders only when every result must be in one of them.
        $required = array_values(array_filter(array_map(fn (mixed $id): ?int => MailJmapIds::row(MailJmapIds::MAILBOX, $id), $this->conditionValues($filter, 'inMailbox', 0, true))));
        if ($required !== []) {
            $folders = array_values(array_filter($named, static fn (MailMailbox $mailbox): bool => in_array($mailbox->id, $required, true)));
        } else {
            $excluded = array_map(fn (mixed $id): ?int => MailJmapIds::row(MailJmapIds::MAILBOX, $id), $this->conditionValues($filter, 'inMailboxOtherThan', 0, true));
            // A folder that is empty and done holds nothing to find (and may refuse to open).
            $folders = array_values(MailMailbox::query()->where('account_id', $account->id)->whereNotIn('id', array_filter($excluded))
                ->where(fn (Builder $q) => $q->where('total_emails', '>', 0)->orWhere('fully_indexed', false))
                ->orderByRaw("case when role = 'inbox' then 0 else 1 end")->orderBy('sort_order')->get()->all());
        }
        $found = $this->textSearch->search($account, $texts, $folders);

        return [$found['hits'], $found['complete']];
    }

    /**
     * Every value of condition $name in the filter tree (strings, or the ids of a list). With
     * $onlyAnd, only conditions every result must meet (top level and AND groups).
     *
     * @param  array<string, mixed>|null  $filter
     * @return list<string>
     */
    private function conditionValues(?array $filter, string $name, int $depth, bool $onlyAnd = false): array
    {
        if ($filter === null || $depth > 8) {
            return [];
        }
        if (isset($filter['operator'])) {
            if ($onlyAnd && $filter['operator'] !== 'AND') {
                return [];
            }
            $found = [];
            foreach (is_array($filter['conditions'] ?? null) ? $filter['conditions'] : [] as $condition) {
                array_push($found, ...$this->conditionValues(is_array($condition) ? $condition : null, $name, $depth + 1, $onlyAnd));
            }

            return $found;
        }
        $value = $filter[$name] ?? null;

        return array_values(array_filter(is_array($value) ? $value : [$value], 'is_string'));
    }

    /**
     * @param  array<string, mixed>|null  $filter
     * @param  array<string, list<int>>  $hits
     * @return list<int>
     */
    private function ids(MailAccount $account, ?array $filter, bool $ascending, bool $collapse, array $hits): array
    {
        $query = MailMessage::query()->where('account_id', $account->id);
        if ($filter !== null) {
            $this->apply($query, $filter, $account, 0, $hits);
        }
        $rows = $query->orderBy('received_at', $ascending ? 'asc' : 'desc')->orderBy('id', $ascending ? 'asc' : 'desc')
            ->limit(self::MAX_SCAN)->toBase()->select(['id', 'thread_id'])->cursor();
        $ids = [];
        $threads = [];
        foreach ($rows as $row) {
            if ($collapse) {
                if (isset($threads[$row->thread_id])) {
                    continue;
                }
                $threads[$row->thread_id] = true;
            }
            $ids[] = (int) $row->id;
        }

        return $ids;
    }

    /** @param  Builder<MailMessage>  $query
     * @param  array<string, mixed>  $filter
     * @param  array<string, list<int>>  $hits
     */
    private function apply(Builder $query, array $filter, MailAccount $account, int $depth, array $hits): void
    {
        if ($depth > 8) {
            throw new JmapMethodException('unsupportedFilter', 'Filter is nested too deep.');
        }
        if (isset($filter['operator'])) {
            $operator = $filter['operator'];
            $conditions = $filter['conditions'] ?? null;
            if (! in_array($operator, ['AND', 'OR', 'NOT'], true) || ! is_array($conditions) || ! array_is_list($conditions)) {
                throw new JmapMethodException('invalidArguments', 'Invalid filter operator.');
            }
            $query->where(function (Builder $group) use ($operator, $conditions, $account, $depth, $hits): void {
                foreach ($conditions as $condition) {
                    if (! is_array($condition)) {
                        throw new JmapMethodException('invalidArguments', 'Filter conditions must be objects.');
                    }
                    $nested = fn (Builder $q) => $this->apply($q, $condition, $account, $depth + 1, $hits);
                    match ($operator) {
                        'AND' => $group->where($nested),
                        'OR' => $group->orWhere($nested),
                        'NOT' => $group->whereNot($nested),
                    };
                }
            });

            return;
        }
        foreach ($filter as $name => $value) {
            if (! in_array($name, self::CONDITIONS, true)) {
                throw new JmapMethodException('unsupportedFilter', 'Unsupported filter condition '.$name.'.');
            }
            $this->condition($query, (string) $name, $value, $account, $hits);
        }
    }

    /** @param  Builder<MailMessage>  $query
     * @param  array<string, list<int>>  $hits
     */
    private function condition(Builder $query, string $name, mixed $value, MailAccount $account, array $hits): void
    {
        $like = static fn (string $text): string => '%'.str_replace(['!', '%', '_'], ['!!', '!%', '!_'], mb_strtolower($text)).'%';
        match ($name) {
            'inMailbox' => $query->where('mailbox_id', $this->mailboxRow($account, $value)),
            'inMailboxOtherThan' => $query->whereNotIn('mailbox_id', array_map(fn (mixed $id): int => $this->mailboxRow($account, $id), is_array($value) ? $value : [$value])),
            'text' => $query->where(fn (Builder $q) => $q->whereRaw('search_text LIKE ? ESCAPE \'!\'', [$like($this->text($value))])
                ->orWhereIntegerInRaw('id', $hits[$value] ?? [])),
            'subject' => $query->whereRaw('lower(subject) LIKE ? ESCAPE \'!\'', [$like($this->text($value))]),
            'from' => $query->whereRaw('lower(from_json) LIKE ? ESCAPE \'!\'', [$like($this->text($value))]),
            'to' => $query->whereRaw('lower(to_json) LIKE ? ESCAPE \'!\'', [$like($this->text($value))]),
            'cc' => $query->whereRaw('lower(cc_json) LIKE ? ESCAPE \'!\'', [$like($this->text($value))]),
            'hasKeyword' => $query->where('keywords', 'like', '%"'.$this->keyword($value).'"%'),
            'notKeyword' => $query->where(fn (Builder $q) => $q->whereNull('keywords')->orWhere('keywords', 'not like', '%"'.$this->keyword($value).'"%')),
            'before' => $query->where('received_at', '<', $this->date($value)),
            'after' => $query->where('received_at', '>=', $this->date($value)),
            'hasAttachment' => $query->where('has_attachment', (bool) $value),
            default => null,
        };
    }

    /** @param  array<string, mixed>|null  $filter */
    private function refuseUnknownConditions(?array $filter, int $depth): void
    {
        if ($filter === null || $depth > 8) {
            return;
        }
        if (isset($filter['operator'])) {
            foreach (is_array($filter['conditions'] ?? null) ? $filter['conditions'] : [] as $condition) {
                $this->refuseUnknownConditions(is_array($condition) ? $condition : null, $depth + 1);
            }

            return;
        }
        foreach (array_keys($filter) as $name) {
            if (! in_array($name, self::CONDITIONS, true)) {
                throw new JmapMethodException('unsupportedFilter', 'Unsupported filter condition '.$name.'.');
            }
        }
    }

    private function mailboxRow(MailAccount $account, mixed $id): int
    {
        $row = MailJmapIds::row(MailJmapIds::MAILBOX, $id);
        if ($row === null || ! MailMailbox::query()->where('account_id', $account->id)->whereKey($row)->exists()) {
            throw new JmapMethodException('invalidArguments', 'Unknown mailbox in filter.');
        }

        return $row;
    }

    /**
     * Every folder an inMailbox condition names, anywhere in the filter tree.
     *
     * @param  array<string, mixed>|null  $filter
     * @return list<MailMailbox>
     */
    private function namedMailboxes(MailAccount $account, ?array $filter, int $depth): array
    {
        if ($filter === null || $depth > 8) {
            return [];
        }
        $found = [];
        if (isset($filter['operator'])) {
            $conditions = $filter['conditions'] ?? null;
            foreach (is_array($conditions) ? $conditions : [] as $condition) {
                if (is_array($condition)) {
                    array_push($found, ...$this->namedMailboxes($account, $condition, $depth + 1));
                }
            }

            return $found;
        }
        $mailbox = $this->inMailbox($account, $filter);

        return $mailbox !== null ? [$mailbox] : [];
    }

    /** @param  array<string, mixed>|null  $filter */
    private function inMailbox(MailAccount $account, ?array $filter): ?MailMailbox
    {
        $id = $filter['inMailbox'] ?? null;
        $row = MailJmapIds::row(MailJmapIds::MAILBOX, $id);

        return $row !== null ? MailMailbox::query()->where('account_id', $account->id)->find($row) : null;
    }

    private function text(mixed $value): string
    {
        if (! is_string($value) || $value === '' || strlen($value) > 512 || preg_match('/[\x00\r\n]/', $value) === 1 || ! mb_check_encoding($value, 'UTF-8')) {
            throw new JmapMethodException('invalidArguments', 'Text filters must be non-empty strings.');
        }

        return $value;
    }

    private function keyword(mixed $value): string
    {
        if (! is_string($value) || preg_match('/^[\x21-\x7e]{1,128}$/', $value) !== 1 || strpbrk($value, '"\\%_') !== false) {
            throw new JmapMethodException('invalidArguments', 'Invalid keyword.');
        }

        return strtolower($value);
    }

    private function date(mixed $value): int
    {
        $time = is_string($value) ? strtotime($value) : false;
        if ($time === false) {
            throw new JmapMethodException('invalidArguments', 'Dates must be UTCDate strings.');
        }

        return $time;
    }

    private function ascending(mixed $sort): bool
    {
        if ($sort === null || $sort === []) {
            return false;
        }
        if (! is_array($sort) || ! array_is_list($sort) || count($sort) !== 1 || ! is_array($sort[0])
            || ($sort[0]['property'] ?? null) !== 'receivedAt') {
            throw new JmapMethodException('unsupportedSort', 'Only receivedAt is supported.');
        }

        return ($sort[0]['isAscending'] ?? false) === true;
    }

    /** @param  list<int>  $ids */
    private function start(array $ids, int $position, mixed $anchor, mixed $anchorOffset): int
    {
        if ($anchor !== null) {
            $row = MailJmapIds::row(MailJmapIds::EMAIL, $anchor);
            $index = $row !== null ? array_search($row, $ids, true) : false;
            if ($index === false) {
                throw new JmapMethodException('anchorNotFound');
            }

            return max(0, $index + (is_int($anchorOffset) ? $anchorOffset : 0));
        }
        if ($position < 0) {
            return max(0, count($ids) + $position);
        }

        return $position;
    }
}
