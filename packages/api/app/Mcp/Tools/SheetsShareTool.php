<?php

declare(strict_types=1);

namespace App\Mcp\Tools;

use App\Mcp\McpDocumentType;

final class SheetsShareTool extends MemberShareTool
{
    protected string $name = 'sheets_share';

    protected string $description = 'Get or set member Drive shares for a spreadsheet (.ycsv). Public links and guest email invites are refused.';

    protected function pathDescription(): string
    {
        return McpDocumentType::spreadsheet()->pathDescription;
    }

    protected function assertSharePath(string $path): void
    {
        McpDocumentType::spreadsheet()->assertPath($path);
    }
}
