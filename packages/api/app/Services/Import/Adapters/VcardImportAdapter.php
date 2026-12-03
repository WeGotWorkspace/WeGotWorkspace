<?php

declare(strict_types=1);

namespace App\Services\Import\Adapters;

use App\Exceptions\ApiHttpException;
use App\Services\Contacts\AddressBookRepository;
use App\Services\Contacts\ContactVcardBlockImporter;
use App\Services\Import\ImportFormatAdapter;
use App\Services\Import\ImportOutcome;
use App\Services\VObject\VObjectPayloadGuard;

/**
 * vCard (`.vcf`) import into one address book: an item is one card block.
 */
final class VcardImportAdapter implements ImportFormatAdapter
{
    public function __construct(
        private readonly AddressBookRepository $books,
        private readonly ContactVcardBlockImporter $importer,
        private readonly VcardStreamScanner $scanner,
    ) {}

    public function kind(): string
    {
        return 'vcard';
    }

    public function maxItemBytes(): int
    {
        return VObjectPayloadGuard::MAX_VCARD_BYTES;
    }

    public function assertWritable(string $username, string $targetId): void
    {
        $book = $this->books->requireAccessibleBook($username, $targetId);
        $this->books->assertWritable($username, $book);
    }

    public function scan($stream): \Generator
    {
        return $this->scanner->scan($stream);
    }

    public function import(string $username, string $targetId, string $itemText): ImportOutcome
    {
        try {
            $this->importer->import($username, $itemText, $targetId);

            return ImportOutcome::created();
        } catch (ApiHttpException $e) {
            if ($e->errorCode() === 'alreadyExists') {
                return ImportOutcome::alreadyThere();
            }
            if (VObjectPayloadGuard::isPayloadBoundError($e)) {
                return ImportOutcome::tooLarge($e->getMessage());
            }
            if ($e->getStatusCode() === 403 || $e->getStatusCode() === 404) {
                // Access changed mid-step: the step re-checks and stops the job.
                throw $e;
            }

            return ImportOutcome::failed($e->getMessage(), $e->errorCode());
        } catch (\Throwable) {
            return ImportOutcome::failed('Could not import contact.');
        }
    }
}
