<?php

declare(strict_types=1);

namespace Tests\Unit\Installer;

use App\Services\Installer\InstallerResponse;
use PHPUnit\Framework\TestCase;

final class InstallerResponseTest extends TestCase
{
    public function test_the_answer_carries_camel_case_names_next_to_the_old_ones(): void
    {
        $body = InstallerResponse::present([
            'ok' => false,
            'error' => 'No.',
            'error_code' => 'data_dir_published',
            'state' => [
                'step' => 'database',
                'db_driver' => 'mysql',
                'db' => ['mysql_host' => 'db', 'mysql_port' => 3306],
                'data_dir' => ['path' => '/srv/data', 'reason' => 'outside', 'inside_web_root' => false],
                'show_browser_ui' => false,
            ],
        ]);

        $this->assertSame('data_dir_published', $body['errorCode']);
        $this->assertSame('data_dir_published', $body['error_code']);
        $this->assertSame('mysql', $body['state']['dbDriver']);
        $this->assertSame('mysql', $body['state']['db_driver']);
        $this->assertSame(['mysql_host' => 'db', 'mysql_port' => 3306, 'mysqlHost' => 'db', 'mysqlPort' => 3306], $body['state']['db']);
        $this->assertFalse($body['state']['dataDir']['insideWebRoot']);
        $this->assertFalse($body['state']['data_dir']['inside_web_root']);
        $this->assertFalse($body['state']['showBrowserUi']);
    }

    public function test_an_empty_database_map_stays_an_object(): void
    {
        $db = new \stdClass;

        $this->assertSame($db, InstallerResponse::present(['state' => ['db' => $db]])['state']['db']);
    }

    public function test_the_payload_takes_camel_case_keys_and_still_the_old_ones(): void
    {
        $this->assertSame(
            ['username' => 'jane', 'mysql_db' => 'office', 'db_driver' => 'mysql', 'show_browser_ui' => true, 'mail_imap_host' => 'imap.example'],
            InstallerResponse::payload(['username' => 'jane', 'mysql_db' => 'office', 'dbDriver' => 'mysql', 'showBrowserUi' => true, 'mailImapHost' => 'imap.example']),
        );
        $this->assertSame(['db_driver' => 'sqlite'], InstallerResponse::payload(['db_driver' => 'mysql', 'dbDriver' => 'sqlite']));
    }
}
