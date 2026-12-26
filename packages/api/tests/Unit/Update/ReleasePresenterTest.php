<?php

declare(strict_types=1);

namespace Tests\Unit\Update;

use App\Services\Update\ReleasePresenter;
use PHPUnit\Framework\TestCase;

final class ReleasePresenterTest extends TestCase
{
    public function test_every_snake_case_release_field_gets_its_camel_case_name(): void
    {
        $presented = ReleasePresenter::present([
            'version' => '0.2.0',
            'package_url' => 'https://updates.test/pkg.zip',
            'checksum_sha256' => 'abc',
            'checksum_signature' => 'sig',
            'min_php' => '8.3.0',
        ]);

        $this->assertNotNull($presented);
        $this->assertSame('https://updates.test/pkg.zip', $presented['packageUrl']);
        $this->assertSame('abc', $presented['checksumSha256']);
        $this->assertSame('sig', $presented['checksumSignature']);
        $this->assertSame('8.3.0', $presented['minPhp']);
        // The old names go along for one release (#3146 removes them).
        $this->assertSame('8.3.0', $presented['min_php']);
    }

    public function test_no_release_stays_null(): void
    {
        $this->assertNull(ReleasePresenter::present(null));
    }
}
