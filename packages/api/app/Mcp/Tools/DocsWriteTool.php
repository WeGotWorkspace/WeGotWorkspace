<?php

declare(strict_types=1);

namespace App\Mcp\Tools;

use App\Mcp\McpDocumentType;
use App\Services\Mcp\McpScopes;
use Laravel\Mcp\Server\Tools\Annotations\IsDestructive;

#[IsDestructive]
final class DocsWriteTool extends DriveDocumentWriteTool
{
    protected string $name = 'docs_write';

    protected string $description = 'Create, update, or delete a collaborative Doc (.md text on Drive). Not Yjs.';

    protected function requiredScope(): string
    {
        return McpScopes::DOCS_WRITE;
    }

    protected function documentType(): McpDocumentType
    {
        return McpDocumentType::doc();
    }
}
