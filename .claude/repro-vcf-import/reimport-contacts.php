<?php

declare(strict_types=1);

/**
 * One-off: empty one address book and import a .vcf into it again, on the server.
 *
 * Safety:
 *  - Always writes a backup .vcf of every card in the book first.
 *  - Refuses to delete when any card in the book is not from the given file
 *    (UIDs are compared; cards without a UID in the file get the server's hash UID).
 *  - Without --apply it only reports (dry run).
 *
 * Usage (run as the web server's user, from anywhere):
 *   php -d memory_limit=1G reimport-contacts.php --install=/path/to/install --user=<username>
 *       -> lists the user's address books
 *   php -d memory_limit=1G reimport-contacts.php --install=/path/to/install --user=<username> \
 *       --empty=<bookToEmpty> --book=<bookToImportInto> --file=/path/to/contacts.vcf \
 *       --backup=/path/to/backup.vcf [--apply]
 *
 * --empty defaults to --book. When they differ, --book must be empty.
 * --install is the folder that holds index.php and packages/api.
 */

$opts = getopt('', ['install:', 'user:', 'book:', 'empty:', 'file:', 'backup:', 'apply', 'chunk:', 'allow-foreign:']);
// Card URIs (comma-separated) that may be deleted although they are not from the file.
$allowForeign = array_filter(explode(',', (string) ($opts['allow-foreign'] ?? '')));
$install = rtrim((string) ($opts['install'] ?? ''), '/');
$username = strtolower(trim((string) ($opts['user'] ?? '')));
$apply = array_key_exists('apply', $opts);
$chunkSize = max(1, (int) ($opts['chunk'] ?? 500));

function out(string $line): void
{
    fwrite(STDOUT, $line.PHP_EOL);
}

function fail(string $line): never
{
    fwrite(STDERR, 'ERROR: '.$line.PHP_EOL);
    exit(1);
}

if ($install === '' || ! is_file($install.'/packages/api/vendor/autoload.php')) {
    fail('--install must be the install folder that contains packages/api/vendor.');
}
if ($username === '') {
    fail('--user is required.');
}

putenv('WGW_APP_ROOT='.$install);
$_ENV['WGW_APP_ROOT'] = $install;
chdir($install.'/packages/api');
require $install.'/packages/api/vendor/autoload.php';
$app = require $install.'/packages/api/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

use App\Models\Card;
use App\Services\Contacts\AddressBookRepository;
use App\Services\Contacts\CardUid;
use App\Services\Contacts\ContactCardMapper;
use App\Services\Contacts\ContactCardRepository;
use App\Services\Contacts\Conversion\ContactCardVcfImportSupport;
use App\Services\Contacts\Conversion\VCardJsContactConverter;

$db = config('database.connections.wgw');
out(sprintf('Database: %s %s', $db['driver'] ?? '?', ($db['driver'] ?? '') === 'sqlite' ? ($db['database'] ?? '?') : (($db['host'] ?? '?').'/'.($db['database'] ?? '?'))));

/** @var AddressBookRepository $books */
$books = $app->make(AddressBookRepository::class);
/** @var ContactCardRepository $cards */
$cards = $app->make(ContactCardRepository::class);
/** @var VCardJsContactConverter $converter */
$converter = $app->make(VCardJsContactConverter::class);

if (! isset($opts['book'])) {
    out("Address books for {$username}:");
    foreach ($books->list($username)['list'] as $row) {
        out(sprintf('  id=%s  name=%s', $row['id'] ?? '?', $row['name'] ?? ''));
    }
    out('Run again with --book=<id> --file=... --backup=...');
    exit(0);
}

$bookId = (string) $opts['book'];
$file = (string) ($opts['file'] ?? '');
$backup = (string) ($opts['backup'] ?? '');
if ($file === '' || ! is_readable($file)) {
    fail('--file must be a readable .vcf.');
}
if ($backup === '' || file_exists($backup)) {
    fail('--backup must be a new file path (it must not exist yet).');
}

$emptyId = (string) ($opts['empty'] ?? $bookId);
$target = $books->requireAccessibleBook($username, $bookId);
$books->assertWritable($username, $target);
$book = $books->requireAccessibleBook($username, $emptyId);
$books->assertWritable($username, $book);
$bookRowId = (int) $book->id;
out(sprintf('Empty:  id=%s row=%d uri=%s', $emptyId, $bookRowId, (string) $book->uri));
out(sprintf('Import: id=%s row=%d uri=%s', $bookId, (int) $target->id, (string) $target->uri));
if ((int) $target->id !== $bookRowId) {
    $targetCount = Card::query()->where('addressbookid', (int) $target->id)->count();
    if ($targetCount > 0) {
        fail("The import address book already holds {$targetCount} cards. Use an empty one. Nothing was changed.");
    }
}

// 1. Which UIDs does the file produce? Same conversion as the import.
$blocks = ContactCardVcfImportSupport::splitVcards((string) file_get_contents($file));
$fileUids = [];
$unreadable = 0;
foreach ($blocks as $block) {
    try {
        $uid = CardUid::normalize((string) ($converter->cardFromVCard($block, 'debug')['uid'] ?? ''));
        if ($uid !== null) {
            $fileUids[$uid] = true;
        }
    } catch (Throwable) {
        $unreadable++;
    }
}
out(sprintf('File: %d cards, %d distinct UIDs, %d unreadable here.', count($blocks), count($fileUids), $unreadable));

// 2. Backup + check every card in the book comes from this file.
$fh = fopen($backup, 'xb');
if ($fh === false) {
    fail('Could not create the backup file.');
}
$inBook = 0;
$foreign = [];
foreach (Card::query()->where('addressbookid', $bookRowId)->orderBy('id')->cursor() as $card) {
    $inBook++;
    $data = (string) $card->carddata;
    fwrite($fh, rtrim(str_replace(["\r\n", "\r"], "\n", $data), "\n")."\n");
    $uid = is_string($card->uid) && $card->uid !== '' ? CardUid::normalize($card->uid) : CardUid::forCardData($data);
    if (($uid === null || ! isset($fileUids[$uid])) && ! in_array((string) $card->uri, $allowForeign, true)) {
        $foreign[] = (string) $card->uri;
    }
}
fclose($fh);
out(sprintf('Book holds %d cards; backup written to %s', $inBook, $backup));

if ($foreign !== []) {
    out(sprintf('STOP: %d card(s) in this book are not from the file, e.g. %s', count($foreign), implode(', ', array_slice($foreign, 0, 5))));
    out('Nothing was deleted or imported.');
    exit(2);
}
out('Check passed: every card in the book is from this file.');

// Deletes resolve a card by its URI across all of the user's books: stop if another
// book of this user has a card with the same URI, so nothing outside this book goes.
$otherBooks = array_values(array_diff($books->accessibleBookNumericIds($username), [$bookRowId]));
$clashes = $otherBooks === [] ? 0 : Card::query()
    ->whereIn('addressbookid', $otherBooks)
    ->whereIn('uri', Card::query()->where('addressbookid', $bookRowId)->select('uri'))
    ->count();
if ($clashes > 0) {
    out("STOP: {$clashes} card(s) in another address book of {$username} share a URI with this book.");
    out('Nothing was deleted or imported.');
    exit(2);
}

if (! $apply) {
    out(sprintf('Dry run: would delete %d cards and import %d cards in chunks of %d. Add --apply to do it.', $inBook, count($blocks), $chunkSize));
    exit(0);
}

// 3. Empty the book through the repository (search index, sync state stay consistent).
$deleted = 0;
$ids = Card::query()->where('addressbookid', $bookRowId)->orderBy('id')->pluck('uri')->all();
foreach ($ids as $uri) {
    $cards->deleteWithPrecondition($username, ContactCardMapper::cardIdFromUri((string) $uri), null, null, false);
    $deleted++;
    if ($deleted % 1000 === 0) {
        out("  deleted {$deleted}/".count($ids));
    }
}
out("Deleted {$deleted} cards.");

// 4. Import in chunks, the same server path as the web app's import.
$created = 0;
$codes = [];
$messages = [];
$chunks = array_chunk($blocks, $chunkSize);
foreach ($chunks as $n => $chunk) {
    try {
        $result = $cards->importVcards($username, implode("\n", $chunk)."\n", $bookId);
        $created += count($result['list']);
        foreach ($result['errors'] as $error) {
            $code = $error['code'] ?? 'other';
            $codes[$code] = ($codes[$code] ?? 0) + 1;
            $messages[$code] ??= $error['message'];
        }
    } catch (Throwable $e) {
        $codes['chunk_failed'] = ($codes['chunk_failed'] ?? 0) + count($chunk);
        $messages['chunk_failed'] ??= $e->getMessage();
    }
    out(sprintf('  chunk %d/%d: created so far %d', $n + 1, count($chunks), $created));
    gc_collect_cycles();
}

$after = Card::query()->where('addressbookid', (int) $target->id)->count();
$left = Card::query()->where('addressbookid', $bookRowId)->count();
out("Created {$created} cards. Import book now holds {$after} cards; emptied book holds {$left}.");
foreach ($codes as $code => $count) {
    out(sprintf('  not imported: %d x %s (%s)', $count, $code, $messages[$code] ?? ''));
}
exit(isset($codes['chunk_failed']) || isset($codes['other']) ? 3 : 0);
