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

/** The whole text of one document type on Drive, capped like drive_read. */
abstract class DriveDocumentReadTool extends WgwMcpTool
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
            'path' => $schema->string()->required()->description($this->documentType()->pathDescription),
        ];
    }

    protected function accessMode(): string
    {
        return 'read';
    }

    protected function target(Request $request): array
    {
        return ['path' => (string) $request->get('path', '')];
    }

    protected function run(Request $request): Response
    {
        $path = trim((string) $request->get('path', ''));
        if ($path === '') {
            throw new \InvalidArgumentException('path is required.');
        }
        $this->documentType()->assertPath($path);

        return $this->json($this->drive->readTextPreview($this->principal(), $path, self::TEXT_MAX_BYTES));
    }
}
