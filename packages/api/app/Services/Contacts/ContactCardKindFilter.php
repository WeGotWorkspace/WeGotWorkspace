<?php

declare(strict_types=1);

namespace App\Services\Contacts;

/**
 * The RFC 9610 `kind` filter condition for ContactCard/query.
 *
 * Kinds come from CardKindIndex, filled from the parsed vCard, so the query
 * never searches raw `carddata` (#3036). A card without a kind, or one the
 * converter refuses, reads as "individual". The Contacts list asks for the
 * group ids in its first request to count contacts before they load.
 */
final class ContactCardKindFilter
{
    /** RFC 9553 §2.1.4 card kinds. */
    public const KINDS = ['individual', 'group', 'org', 'location', 'device', 'application'];

    private const DEFAULT_KIND = 'individual';

    public function __construct(
        private readonly CardKindIndex $index,
    ) {}

    /**
     * @param  list<string>  $ids  ContactCard ids from one book, in query order
     * @return list<string> the ids whose kind is $kind, in the same order
     */
    public function keep(int $addressBookId, array $ids, string $kind): array
    {
        $kinds = $this->kindsOfMarkedCards($addressBookId);

        return array_values(array_filter(
            $ids,
            static fn (string $id): bool => ($kinds[$id] ?? self::DEFAULT_KIND) === $kind,
        ));
    }

    /**
     * @return array<string, string> card id => kind, for cards that name a kind
     */
    private function kindsOfMarkedCards(int $addressBookId): array
    {
        $kinds = [];
        foreach ($this->index->kindsByUri($addressBookId) as $uri => $kind) {
            $kinds[ContactCardMapper::cardIdFromUri((string) $uri)] = $kind;
        }

        return $kinds;
    }
}
