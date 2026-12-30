<?php

declare(strict_types=1);

namespace App\Mcp\Tools;

use App\Mcp\McpDocumentType;
use App\Services\Auth\AdminRoleResolver;
use App\Services\Drive\DriveService;
use App\Services\Mcp\McpAuditLogger;
use Illuminate\Contracts\JsonSchema\JsonSchema;
use Laravel\Mcp\Request;
use Laravel\Mcp\Response;

/** Drive search narrowed to one document type (Docs, Sheets). */
abstract class DriveDocumentSearchTool extends WgwMcpTool
{
    public function __construct(
        McpAuditLogger $audit,
        AdminRoleResolver $adminRoles,
        private DriveService $drive,
    ) {
        parent::__construct($audit, $adminRoles);
    }

    abstract protected function documentType(): McpDocumentType;

    public function schema(JsonSchema $schema): array
    {
        return [
            'query' => $schema->string()->min(2)->description('Search query'),
            'limit' => $schema->integer()->min(1)->max(100)->description('Max results (default 20)'),
        ];
    }

    protected function accessMode(): string
    {
        return 'read';
    }

    protected function target(Request $request): array
    {
        return ['query' => (string) $request->get('query', '')];
    }

    protected function run(Request $request): Response
    {
        $validated = $request->validate([
            'query' => ['required', 'string', 'min:2'],
            'limit' => ['nullable', 'integer', 'min:1', 'max:100'],
        ]);
        $limit = (int) ($validated['limit'] ?? 20);
        $type = $this->documentType();

        $found = $this->drive->search((string) $this->user()->username, (string) $validated['query'], $limit * 4);
        $files = [];
        foreach ($found['files'] as $entry) {
            if ((string) $entry['type'] === 'dir' || ! $type->matches((string) $entry['path'])) {
                continue;
            }
            $files[] = $entry;
            if (count($files) >= $limit) {
                break;
            }
        }

        return $this->json([
            'location' => $found['location'],
            'files' => $files,
        ]);
    }
}
