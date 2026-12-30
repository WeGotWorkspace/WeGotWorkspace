<?php

declare(strict_types=1);

namespace App\Mcp\Tools;

use App\Mcp\McpDocumentType;
use App\Services\Mcp\McpScopes;
use Laravel\Mcp\Server\Tools\Annotations\IsReadOnly;

#[IsReadOnly]
final class DocsReadTool extends DriveDocumentReadTool
{
    protected string $name = 'docs_read';

    protected string $description = 'Read a collaborative Doc (.md on Drive) the signed-in user can access (size capped like drive_read).';

    protected function requiredScope(): string
    {
        return McpScopes::DOCS_READ;
    }

    protected function documentType(): McpDocumentType
    {
        return McpDocumentType::doc();
    }
}
