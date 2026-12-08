<?php

declare(strict_types=1);

namespace Tests\Unit\AppleArchive;

use App\Services\AppleArchive\AppleArchive;
use App\Services\AppleArchive\AppleEpoch;
use App\Services\AppleArchive\SqliteWal;
use App\Services\Contacts\AppleArchive\ContactsArchiveMapper;
use PHPUnit\Framework\TestCase;
use Tests\Support\AppleArchive\AbbuFixture;

final class AppleArchiveWalTest extends TestCase
{
    private string $dir;

    protected function setUp(): void
    {
        $this->dir = sys_get_temp_dir().'/wgw-wal-'.bin2hex(random_bytes(6));
        mkdir($this->dir, 0700, true);
    }

    protected function tearDown(): void
    {
        exec('rm -rf '.escapeshellarg($this->dir));
    }

    /** A source whose newest contact lives only in the -wal file. */
    private function archiveWithWalOnlyContact(): string
    {
        $fixture = new AbbuFixture($this->dir.'/src/AddressBook-v22.abcddb', wal: true);
        $fixture->contact(['ZFIRSTNAME' => 'Disk', 'ZLASTNAME' => 'Row']);
        $fixture->db->exec('PRAGMA wal_checkpoint(TRUNCATE)');
        $fixture->contact(['ZFIRSTNAME' => 'Wal', 'ZLASTNAME' => 'Only']);
        $files = $fixture->archiveFiles('Sources/AAAA-1/', $this->dir.'/copy');

        return AbbuFixture::zip($this->dir.'/a.zip', $files);
    }

    public function test_reads_wal_only_contact(): void
    {
        $archive = AppleArchive::extract($this->archiveWithWalOnlyContact(), $this->dir.'/out', new ContactsArchiveMapper);

        $this->assertFileExists($this->dir.'/out/Sources/AAAA-1/AddressBook-v22.abcddb-wal');
        $listing = $archive->listSources();
        $this->assertSame(2, $listing['sources'][0]->items, 'The contact that only exists in the WAL must be counted.');

        $source = $archive->source('AAAA-1');
        $batch = (new ContactsArchiveMapper)->map($archive->open($source), $source, null, 10);
        $text = implode('', array_map(static fn ($i): string => $i->text, $batch->items));
        $this->assertStringContainsString('FN:Wal Only', $text);
    }

    public function test_opening_the_database_without_its_wal_would_miss_the_row(): void
    {
        $this->archiveWithWalOnlyContact();
        $copy = $this->dir.'/main-only';
        mkdir($copy);
        copy($this->dir.'/copy/AAAA-1-AddressBook-v22.abcddb', $copy.'/AddressBook-v22.abcddb');
        $count = (int) SqliteWal::open($copy.'/AddressBook-v22.abcddb')->int('SELECT count(*) FROM ZABCDRECORD');

        $this->assertSame(1, $count, 'Guards the test above: the main file alone lacks the WAL-only row.');
    }

    public function test_open_copy_replays_the_wal_and_leaves_the_original_alone(): void
    {
        $this->archiveWithWalOnlyContact();
        $original = $this->dir.'/orig';
        mkdir($original);
        foreach (['', '-wal', '-shm'] as $suffix) {
            copy($this->dir.'/copy/AAAA-1-AddressBook-v22.abcddb'.$suffix, $original.'/AddressBook-v22.abcddb'.$suffix);
        }
        $before = md5_file($original.'/AddressBook-v22.abcddb-wal');
        $pdo = SqliteWal::openCopy($original.'/AddressBook-v22.abcddb', $this->dir.'/work');

        $this->assertSame(2, $pdo->int('SELECT count(*) FROM ZABCDRECORD'));
        $this->assertSame($before, md5_file($original.'/AddressBook-v22.abcddb-wal'));
    }

    public function test_a_damaged_source_fails_alone_and_the_others_carry_on(): void
    {
        $good = new AbbuFixture($this->dir.'/g/AddressBook-v22.abcddb');
        $good->contact(['ZFIRSTNAME' => 'Ok']);
        $files = $good->archiveFiles('Sources/GOOD-1/', $this->dir.'/c');
        $files['Sources/BAD-1/AddressBook-v22.abcddb'] = 'bytes:this is not sqlite at all';
        $archive = AppleArchive::extract(AbbuFixture::zip($this->dir.'/a.zip', $files), $this->dir.'/out', new ContactsArchiveMapper);

        $listing = $archive->listSources();
        $this->assertSame(['GOOD-1'], array_map(static fn ($s): string => $s->id, $listing['sources']));
        $this->assertSame([['id' => 'BAD-1', 'code' => 'unreadable_source']], $listing['failed']);
    }

    public function test_apple_epoch_is_2001_01_01(): void
    {
        $this->assertSame(978_307_200, AppleEpoch::toUnix(0));
        $this->assertSame(['year' => 2001, 'month' => 1, 'day' => 2], AppleEpoch::toDateParts(86400));
        $noYear = (new \DateTimeImmutable('1604-04-12 12:00:00 UTC'))->getTimestamp() - 978_307_200;
        $this->assertSame(['year' => 1604, 'month' => 4, 'day' => 12], AppleEpoch::toDateParts($noYear));
    }
}
