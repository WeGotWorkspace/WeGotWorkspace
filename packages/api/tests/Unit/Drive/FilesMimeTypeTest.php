<?php

declare(strict_types=1);

namespace Tests\Unit\Drive;

use App\Providers\RequestTimingServiceProvider;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

final class FilesMimeTypeTest extends TestCase
{
    public function test_a_spreadsheet_has_a_type(): void
    {
        $dir = sys_get_temp_dir().'/wgw-mime-'.bin2hex(random_bytes(4));
        mkdir($dir);
        $file = $dir.'/Budget.ycsv';
        file_put_contents($file, "---\nycsv_version: 1\n---\nnaam,bedrag\nAnn,5\n");

        try {
            $detector = RequestTimingServiceProvider::mimeTypes();
            $this->assertSame('text/csv', $detector->detectMimeTypeFromFile($file));
            $this->assertSame('text/csv', $detector->detectMimeTypeFromPath('Budget.ycsv'));
        } finally {
            @unlink($file);
            @rmdir($dir);
        }
    }

    public function test_the_files_disk_answers_a_type_for_a_spreadsheet(): void
    {
        $disk = Storage::build([
            'driver' => 'wgw_local',
            'root' => sys_get_temp_dir().'/wgw-mime-disk-'.bin2hex(random_bytes(4)),
        ]);
        $disk->put('Budget.ycsv', "---\nycsv_version: 1\n---\na\n1\n");

        $this->assertSame('text/csv', $disk->mimeType('Budget.ycsv'));
    }
}
