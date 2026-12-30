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

/** Create, replace, or delete the whole text of one document type on Drive. Not Yjs. */
abstract class DriveDocumentWriteTool extends WgwMcpTool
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
        $type = $this->documentType();

        return [
            'action' => $schema->string()->enum(['create', 'update', 'delete'])->required()
                ->description('create, update, or delete'),
            'path' => $schema->string()->required()->description($type->pathDescription),
            'text' => $schema->string()->description($type->textDescription),
        ];
    }

    protected function accessMode(): string
    {
        return 'write';
    }

    protected function target(Request $request): array
    {
        return [
            'action' => (string) $request->get('action', ''),
            'path' => (string) $request->get('path', ''),
        ];
    }

    protected function run(Request $request): Response
    {
        $action = $this->writeAction($request);
        $path = trim((string) $request->get('path', ''));
        if ($path === '') {
            throw new \InvalidArgumentException('path is required.');
        }
        $type = $this->documentType();
        $type->assertPath($path);

        $principal = $this->principal();
        if ($action === 'delete') {
            return $this->json([
                'ok' => true,
                'result' => $this->drive->deleteItems($principal, [['path' => $path]]),
            ]);
        }

        $text = (string) $request->get('text', '');
        $this->assertTextWithinCap($text);
        $exists = $this->exists($principal, $path);
        if ($action === 'create' && $exists) {
            throw new \InvalidArgumentException('A '.$type->noun.' already exists at this path.');
        }
        if ($action === 'update' && ! $exists) {
            throw new \InvalidArgumentException(ucfirst($type->noun).' not found.');
        }

        return $this->json($this->drive->writeText($principal, $path, $text, self::TEXT_MAX_BYTES));
    }

    /**
     * Whether a readable file exists at $path. Access denied still throws.
     *
     * @param  array{username: string, role: string}  $principal
     */
    private function exists(array $principal, string $path): bool
    {
        try {
            $this->drive->assertReadableFile($principal, $path);

            return true;
        } catch (\InvalidArgumentException $e) {
            if (str_contains($e->getMessage(), 'not found')) {
                return false;
            }

            throw $e;
        }
    }
}
