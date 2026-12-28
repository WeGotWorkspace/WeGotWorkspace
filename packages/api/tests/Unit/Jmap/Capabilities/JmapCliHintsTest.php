<?php

declare(strict_types=1);

namespace Tests\Unit\Jmap\Capabilities;

use App\Services\Jmap\Capabilities\JmapCliHints;
use PHPUnit\Framework\TestCase;

final class JmapCliHintsTest extends TestCase
{
    public function test_drive_nodes_show_whether_each_is_a_file_or_a_folder(): void
    {
        // `type` on a FileNode is the media type, empty for a folder; `nodeType` is file or directory.
        $columns = JmapCliHints::TYPES['FileNode']['columns'];

        $this->assertContains('nodeType', $columns);
        $this->assertNotContains('type', $columns);
    }
}
