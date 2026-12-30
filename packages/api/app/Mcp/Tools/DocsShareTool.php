<?php

declare(strict_types=1);

namespace App\Mcp\Tools;

use App\Mcp\McpDocumentType;

final class DocsShareTool extends MemberShareTool
{
    protected string $name = 'docs_share';

    protected string $description = 'Get or set member Drive shares for a Doc (.md). Public links and guest email invites are refused.';

    protected function pathDescription(): string
    {
        return McpDocumentType::doc()->pathDescription;
    }

    protected function assertSharePath(string $path): void
    {
        McpDocumentType::doc()->assertPath($path);
    }
}
