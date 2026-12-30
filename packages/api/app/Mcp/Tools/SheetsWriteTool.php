<?php

declare(strict_types=1);

namespace App\Mcp\Tools;

use App\Mcp\McpDocumentType;
use App\Services\Mcp\McpScopes;
use Laravel\Mcp\Server\Tools\Annotations\IsDestructive;

#[IsDestructive]
final class SheetsWriteTool extends DriveDocumentWriteTool
{
    protected string $name = 'sheets_write';

    protected string $description = 'Create, update, or delete a spreadsheet (.ycsv on Drive). Writes the whole YCSV text; no cell-range edits. Not Yjs.';

    protected function requiredScope(): string
    {
        return McpScopes::SHEETS_WRITE;
    }

    protected function documentType(): McpDocumentType
    {
        return McpDocumentType::spreadsheet();
    }
}
