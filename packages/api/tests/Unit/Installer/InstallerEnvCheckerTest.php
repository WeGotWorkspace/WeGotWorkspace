<?php

declare(strict_types=1);

namespace Tests\Unit\Installer;

use App\Services\Installer\InstallerEnvChecker;
use Illuminate\Support\Facades\File;
use Tests\Support\WgwInstallFixture;
use Tests\TestCase;

/**
 * php-imap is not an installer check in v0.9. A missing optional row must still
 * never block install or update — allPassed() ignores optional failures.
 */
final class InstallerEnvCheckerTest extends TestCase
{
    public function test_check_all_does_not_warn_about_imap(): void
    {
        $checks = $this->app->make(InstallerEnvChecker::class)->checkAll('sqlite');

        foreach ($checks as $check) {
            $this->assertStringNotContainsStringIgnoringCase('imap', $check['label']);
            $this->assertStringNotContainsStringIgnoringCase('imap', $check['detail']);
        }
    }

    public function test_all_passed_ignores_failing_optional_rows_but_not_required_ones(): void
    {
        $checker = $this->app->make(InstallerEnvChecker::class);
        $requiredOk = ['ok' => true, 'label' => 'PHP version', 'detail' => '8.3'];
        $optionalMissing = ['ok' => false, 'label' => 'Extension: imap (optional)', 'detail' => 'Missing', 'optional' => true];
        $requiredMissing = ['ok' => false, 'label' => 'Extension: pdo', 'detail' => 'Missing'];

        $this->assertTrue($checker->allPassed([$requiredOk, $optionalMissing]));
        $this->assertFalse($checker->allPassed([$requiredOk, $optionalMissing, $requiredMissing]));
    }

    public function test_check_all_checks_the_configured_storage_path(): void
    {
        $root = sys_get_temp_dir().'/wgw-env-checker-'.uniqid('', true);
        mkdir($root.'/packages/api/vendor', 0775, true);
        touch($root.'/packages/api/vendor/autoload.php');
        WgwInstallFixture::bindInstallRoot($root, $root.'/content');
        $this->app->useStoragePath($root.'/storage');

        try {
            $labels = array_column($this->app->make(InstallerEnvChecker::class)->checkAll('sqlite'), 'label');
        } finally {
            File::deleteDirectory($root);
        }

        $this->assertContains('Writable: '.$root.'/storage', $labels);
    }

    public function test_before_a_database_is_chosen_either_pdo_driver_passes(): void
    {
        $checks = $this->app->make(InstallerEnvChecker::class)->checkAll(InstallerEnvChecker::ANY_DRIVER);
        $labels = array_column($checks, 'label');

        $this->assertContains('Database driver (pdo_sqlite or pdo_mysql)', $labels);
        $this->assertNotContains('Extension: pdo_mysql', $labels);
        $this->assertNotContains('Extension: pdo_sqlite', $labels);
        $row = $checks[array_search('Database driver (pdo_sqlite or pdo_mysql)', $labels, true)];
        $this->assertTrue($row['ok']);
        $this->assertStringContainsString('pdo_sqlite', $row['detail']);
    }

    public function test_a_chosen_database_checks_its_own_driver(): void
    {
        $checker = $this->app->make(InstallerEnvChecker::class);

        $this->assertContains('Extension: pdo_mysql', array_column($checker->checkAll('mysql'), 'label'));
        $this->assertContains('Extension: pdo_sqlite', array_column($checker->checkAll('sqlite'), 'label'));
        $this->assertNull($checker->missingDriverMessage('sqlite'));
        $this->assertNull($checker->missingDriverMessage('mysql'));
    }
}
