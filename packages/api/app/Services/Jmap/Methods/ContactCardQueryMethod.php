<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Contacts\AddressBookRepository;
use App\Services\Contacts\CardTextIndex;
use App\Services\Contacts\ContactCardKindFilter;
use App\Services\Contacts\ContactCardMapper;
use App\Services\Contacts\ContactCardRepository;
use App\Services\Jmap\JmapAccountStateCodec;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\HandlesQueryArguments;

/**
 * ContactCard/query over the existing ContactCardRepository::query().
 *
 * The repository requires filter.inAddressBook and supports the uid
 * condition; kind is applied on top by ContactCardKindFilter, and text
 * (name, nickname, email, phone, organisation; case and accents ignored)
 * by CardTextIndex (#3087). The envelope
 * fans a book-less query out over every owned book
 * (RFC 9610 filter conditions are optional). Filter conditions and sort
 * comparators the backing query cannot honour are rejected with
 * unsupportedFilter / unsupportedSort (RFC 8620 §5.5) instead of silently
 * returning wrongly-ordered or unfiltered results. Position/limit windowing
 * happens here, after the per-book merge.
 */
final class ContactCardQueryMethod implements JmapMethodInterface
{
    use HandlesQueryArguments;

    private const SUPPORTED_FILTER_CONDITIONS = ['inAddressBook', 'uid', 'uidIn', 'kind', 'text'];

    /** A longer query is refused: no card field is searched that long. */
    private const MAX_TEXT_LENGTH = 200;

    public function __construct(
        private readonly AddressBookRepository $books,
        private readonly ContactCardRepository $cards,
        private readonly ContactCardKindFilter $kinds,
        private readonly CardTextIndex $texts,
    ) {}

    public static function name(): string
    {
        return 'ContactCard/query';
    }

    public static function capability(): string
    {
        return JmapCapabilities::CONTACTS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $filter = $this->queryFilter($args, self::SUPPORTED_FILTER_CONDITIONS);
        // The backing query only orders by card uri.
        $this->rejectQuerySort($args);
        [$position, $limit] = $this->queryWindowArguments($args);

        $kind = $filter['kind'] ?? null;
        if ($kind !== null && (! is_string($kind) || $kind === '')) {
            throw new JmapMethodException('invalidArguments', 'filter.kind must be a non-empty string.');
        }
        if ($kind !== null && ! in_array($kind, ContactCardKindFilter::KINDS, true)) {
            throw new JmapMethodException('unsupportedFilter', 'filter.kind must be an RFC 9553 card kind.');
        }

        $text = $filter['text'] ?? null;
        if ($text !== null && (! is_string($text) || trim($text) === '' || mb_strlen($text) > self::MAX_TEXT_LENGTH)) {
            throw new JmapMethodException('invalidArguments', 'filter.text must be a non-empty string of at most '.self::MAX_TEXT_LENGTH.' characters.');
        }

        $uidIn = $filter['uidIn'] ?? null;
        if ($uidIn !== null) {
            if (! is_array($uidIn) || $uidIn === [] || ! array_is_list($uidIn)
                || array_filter($uidIn, static fn (mixed $u): bool => ! is_string($u) || trim($u) === '') !== []) {
                throw new JmapMethodException('invalidArguments', 'filter.uidIn must be a non-empty list of non-empty strings.');
            }
            if (count($uidIn) > JmapCapabilities::MAX_OBJECTS_IN_GET) {
                throw new JmapMethodException('requestTooLarge', 'filter.uidIn exceeds maxObjectsInGet.');
            }
        }

        $tokens = $this->books->syncTokens($username);
        $queryState = JmapAccountStateCodec::compose($tokens);

        $bookUris = [];
        $inAddressBook = $filter['inAddressBook'] ?? null;
        if ($inAddressBook !== null) {
            if (! is_string($inAddressBook) || $inAddressBook === '') {
                throw new JmapMethodException('invalidArguments', 'filter.inAddressBook must be a non-empty id.');
            }
            $bookUris = [$inAddressBook];
        } else {
            $bookUris = array_keys($tokens);
        }

        $ids = [];
        foreach ($bookUris as $bookUri) {
            $bookFilter = ['inAddressBook' => $bookUri];
            if (isset($filter['uid'])) {
                $bookFilter['uid'] = $filter['uid'];
            }
            if ($uidIn !== null) {
                $bookFilter['uidIn'] = $uidIn;
            }
            $bookIds = $this->cards->query($username, $bookFilter, null)['ids'];
            $bookId = $kind !== null || $text !== null
                ? (int) $this->books->requireAccessibleBook($username, $bookUri)->id
                : 0;
            if ($kind !== null) {
                $bookIds = $this->kinds->keep($bookId, $bookIds, $kind);
            }
            if ($text !== null) {
                $matching = [];
                foreach (array_keys($this->texts->urisMatching($bookId, trim($text))) as $uri) {
                    $matching[ContactCardMapper::cardIdFromUri((string) $uri)] = true;
                }
                $bookIds = array_values(array_filter($bookIds, static fn (string $id): bool => isset($matching[$id])));
            }
            array_push($ids, ...$bookIds);
        }

        return $this->queryResponse($username, $queryState, $ids, $position, $limit);
    }
}
