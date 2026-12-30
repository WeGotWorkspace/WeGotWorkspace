<?php

declare(strict_types=1);

namespace App\Mcp\Tools;

use App\Mcp\McpDocumentType;
use App\Services\Mcp\McpScopes;
use Laravel\Mcp\Server\Tools\Annotations\IsReadOnly;

#[IsReadOnly]
final class SheetsReadTool extends DriveDocumentReadTool
{
    protected string $name = 'sheets_read';

    protected string $description = 'Read a spreadsheet (.ycsv on Drive) as its whole YCSV text: CSV with YAML frontmatter (size capped like drive_read).';

    protected function requiredScope(): string
    {
        return McpScopes::SHEETS_READ;
    }

    protected function documentType(): McpDocumentType
    {
        return McpDocumentType::spreadsheet();
    }
}
