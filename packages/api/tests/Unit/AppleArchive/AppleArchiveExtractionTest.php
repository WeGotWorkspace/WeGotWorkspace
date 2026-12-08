<?php

declare(strict_types=1);

namespace Tests\Unit\AppleArchive;

use App\Services\AppleArchive\AppleArchiveException;
use App\Services\AppleArchive\ArchiveProfile;
use App\Services\AppleArchive\ZipSafeExtractor;
use PHPUnit\Framework\TestCase;
use Tests\Support\AppleArchive\AbbuFixture;

final class AppleArchiveExtractionTest extends TestCase
{
    private string $dir;

    private ArchiveProfile $profile;

    protected function setUp(): void
    {
        $this->dir = sys_get_temp_dir().'/wgw-abbu-'.bin2hex(random_bytes(6));
        mkdir($this->dir, 0700, true);
        $this->profile = new ArchiveProfile('AddressBook-v22.abcddb', 'Sources', '.AddressBook-v22_SUPPORT/_EXTERNAL_DATA');
    }

    protected function tearDown(): void
    {
        exec('rm -rf '.escapeshellarg($this->dir));
    }

    /** @param array<string, string> $files */
    private function zip(array $files, ?string $wrapper = 'Contacts.abbu'): string
    {
        return AbbuFixture::zip($this->dir.'/a.zip', $files, $wrapper);
    }

    public function test_only_the_needed_entries_are_extracted_and_the_wrapper_folder_is_stripped(): void
    {
        $zip = $this->zip([
            'AddressBook-v22.abcddb' => 'bytes:db',
            'AddressBook-v22.abcddb-wal' => 'bytes:wal',
            'Sources/AAA-1/AddressBook-v22.abcddb' => 'bytes:db2',
            'Sources/AAA-1/.AddressBook-v22_SUPPORT/_EXTERNAL_DATA/PHOTO-1' => 'bytes:img',
            'Sources/AAA-1/Metadata/person.abcdp' => 'bytes:plist',
            'ABAssistantChangelog.aclcddb' => 'bytes:other',
            'Sources/AAA-1/SyncAnchor' => 'bytes:anchor',
        ]);
        $written = (new ZipSafeExtractor)->extract($zip, $this->dir.'/out', $this->profile);

        sort($written);
        $this->assertSame([
            'AddressBook-v22.abcddb',
            'AddressBook-v22.abcddb-wal',
            'Sources/AAA-1/.AddressBook-v22_SUPPORT/_EXTERNAL_DATA/PHOTO-1',
            'Sources/AAA-1/AddressBook-v22.abcddb',
        ], $written);
        $this->assertFileDoesNotExist($this->dir.'/out/Sources/AAA-1/Metadata/person.abcdp');
        $this->assertSame('img', file_get_contents($this->dir.'/out/Sources/AAA-1/.AddressBook-v22_SUPPORT/_EXTERNAL_DATA/PHOTO-1'));
    }

    public function test_rejects_path_traversal(): void
    {
        $zip = $this->zip(['AddressBook-v22.abcddb' => 'bytes:db', '../../evil.txt' => 'bytes:x'], null);

        try {
            (new ZipSafeExtractor)->extract($zip, $this->dir.'/out', $this->profile);
            $this->fail('A path with .. must be refused.');
        } catch (AppleArchiveException $e) {
            $this->assertSame(AppleArchiveException::UNSAFE_ARCHIVE, $e->errorCode);
        }
        $this->assertFileDoesNotExist($this->dir.'/evil.txt');
        $this->assertFileDoesNotExist(dirname($this->dir).'/evil.txt');
    }

    public function test_rejects_absolute_and_backslash_paths(): void
    {
        foreach (['/etc/passwd', 'C:/x', 'a\\..\\b'] as $name) {
            $zip = new \ZipArchive;
            $path = $this->dir.'/abs.zip';
            $zip->open($path, \ZipArchive::CREATE | \ZipArchive::OVERWRITE);
            $zip->addFromString($name, 'x');
            $zip->close();
            try {
                (new ZipSafeExtractor)->extract($path, $this->dir.'/out', $this->profile);
                $this->fail('Unsafe name accepted: '.$name);
            } catch (AppleArchiveException $e) {
                $this->assertSame(AppleArchiveException::UNSAFE_ARCHIVE, $e->errorCode, $name);
            }
        }
    }

    public function test_rejects_symlinks(): void
    {
        $path = $this->dir.'/link.zip';
        $zip = new \ZipArchive;
        $zip->open($path, \ZipArchive::CREATE | \ZipArchive::OVERWRITE);
        $zip->addFromString('AddressBook-v22.abcddb', '/etc/passwd');
        $zip->setExternalAttributesName('AddressBook-v22.abcddb', \ZipArchive::OPSYS_UNIX, 0120777 << 16);
        $zip->close();

        $this->expectException(AppleArchiveException::class);
        (new ZipSafeExtractor)->extract($path, $this->dir.'/out', $this->profile);
    }

    public function test_enforces_total_size_file_size_and_file_count_limits(): void
    {
        $zip = $this->zip(['AddressBook-v22.abcddb' => 'bytes:'.str_repeat('a', 5000), 'Sources/A/AddressBook-v22.abcddb' => 'bytes:'.str_repeat('b', 5000)]);
        $cases = [
            'total' => ['maxTotalBytes' => 8000],
            'file' => ['maxFileBytes' => 4000],
            'files' => ['maxFiles' => 1],
            'entries' => ['maxEntries' => 1],
        ];
        foreach ($cases as $label => $limits) {
            try {
                (new ZipSafeExtractor)->extract($zip, $this->dir.'/out-'.$label, $this->profile, ...$limits);
                $this->fail("Limit $label not enforced.");
            } catch (AppleArchiveException $e) {
                $this->assertSame(AppleArchiveException::ARCHIVE_TOO_LARGE, $e->errorCode, $label);
            }
        }
    }

    public function test_a_file_that_is_not_a_zip_is_refused(): void
    {
        file_put_contents($this->dir.'/x.zip', 'not a zip');

        $this->expectException(AppleArchiveException::class);
        (new ZipSafeExtractor)->extract($this->dir.'/x.zip', $this->dir.'/out', $this->profile);
    }

    public function test_macos_resource_forks_are_ignored(): void
    {
        $zip = $this->zip(['AddressBook-v22.abcddb' => 'bytes:db']);
        $z = new \ZipArchive;
        $z->open($zip);
        $z->addFromString('__MACOSX/Contacts.abbu/._AddressBook-v22.abcddb', 'fork');
        $z->close();

        $written = (new ZipSafeExtractor)->extract($zip, $this->dir.'/out', $this->profile);
        $this->assertSame(['AddressBook-v22.abcddb'], $written);
    }
}
