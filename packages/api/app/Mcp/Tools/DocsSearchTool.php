<?php

declare(strict_types=1);

namespace App\Mcp\Tools;

use App\Mcp\McpDocumentType;
use App\Services\Mcp\McpScopes;
use Laravel\Mcp\Server\Tools\Annotations\IsReadOnly;

#[IsReadOnly]
final class DocsSearchTool extends DriveDocumentSearchTool
{
    protected string $name = 'docs_search';

    protected string $description = 'Search collaborative Docs (.md files on Drive) the signed-in user can access.';

    protected function requiredScope(): string
    {
        return McpScopes::DOCS_READ;
    }

    protected function documentType(): McpDocumentType
    {
        return McpDocumentType::doc();
    }
}
