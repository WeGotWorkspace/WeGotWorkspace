<?php

declare(strict_types=1);

namespace App\Mcp\Tools;

use App\Mcp\McpDocumentType;
use App\Services\Mcp\McpScopes;
use Laravel\Mcp\Server\Tools\Annotations\IsReadOnly;

#[IsReadOnly]
final class SheetsSearchTool extends DriveDocumentSearchTool
{
    protected string $name = 'sheets_search';

    protected string $description = 'Search spreadsheets (.ycsv files on Drive) the signed-in user can access.';

    protected function requiredScope(): string
    {
        return McpScopes::SHEETS_READ;
    }

    protected function documentType(): McpDocumentType
    {
        return McpDocumentType::spreadsheet();
    }
}
