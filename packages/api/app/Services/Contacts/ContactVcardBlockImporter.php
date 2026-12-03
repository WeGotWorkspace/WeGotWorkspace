<?php

declare(strict_types=1);

namespace App\Services\Contacts;

use App\Services\Contacts\Conversion\ContactCardVcfImportSupport;
use App\Services\Contacts\Conversion\VCardJsContactConverter;

/**
 * Imports one vCard block into one address book: the unit of work of the import
 * queue (#2388). A UID already in the book is the 409 `alreadyExists` of
 * {@see ContactCardUidGuard}; the existing card stays. A block without UID gets
 * the UID seeded from its text, so a later export of the same contact matches.
 */
final class ContactVcardBlockImporter
{
    public function __construct(
        private readonly AddressBookRepository $books,
        private readonly ContactCardRepository $cards,
        private readonly VCardJsContactConverter $converter,
    ) {}

    /**
     * @return array<string, mixed> the created card
     */
    public function import(string $username, string $vcard, string $addressBookId): array
    {
        $book = $this->books->requireAccessibleBook($username, $addressBookId);
        $this->books->assertWritable($username, $book);

        $card = ContactCardVcfImportSupport::withSeededUid($this->converter->cardFromVCard($vcard), $vcard);

        return $this->cards->create(
            $username,
            ContactCardVcfImportSupport::createPayload($card, $this->books->viewerApiId($username, $book)),
        );
    }
}
