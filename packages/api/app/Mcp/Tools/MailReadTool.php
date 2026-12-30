<?php

declare(strict_types=1);

namespace App\Mcp\Tools;

use App\Mcp\McpMailGateway;
use App\Services\Auth\AdminRoleResolver;
use App\Services\Mcp\McpAuditLogger;
use App\Services\Mcp\McpScopes;
use Illuminate\Contracts\JsonSchema\JsonSchema;
use Laravel\Mcp\Request;
use Laravel\Mcp\Response;
use Laravel\Mcp\Server\Tools\Annotations\IsReadOnly;

#[IsReadOnly]
final class MailReadTool extends WgwMcpTool
{
    protected string $name = 'mail_read';

    protected string $description = 'Read one message from a mail account the signed-in user may use: headers, plain text (size capped like drive_read; truncated: true when cut), and the attachment list.';

    public function __construct(
        McpAuditLogger $audit,
        AdminRoleResolver $adminRoles,
        private McpMailGateway $mail,
    ) {
        parent::__construct($audit, $adminRoles);
    }

    public function schema(JsonSchema $schema): array
    {
        return [
            'accountId' => $schema->string()->description('Mail account id (mail-…). Default: the personal account.'),
            'emailId' => $schema->string()->required()->description('Message id from mail_search'),
        ];
    }

    protected function requiredScope(): string
    {
        return McpScopes::MAIL_READ;
    }

    protected function accessMode(): string
    {
        return 'read';
    }

    protected function target(Request $request): array
    {
        return [
            'accountId' => (string) $request->get('accountId', ''),
            'emailId' => (string) $request->get('emailId', ''),
        ];
    }

    protected function run(Request $request): Response
    {
        $emailId = trim((string) $request->get('emailId', ''));
        if ($emailId === '') {
            throw new \InvalidArgumentException('emailId is required.');
        }
        $username = (string) $this->user()->username;
        $accountId = $this->mail->accountId($username, $request->get('accountId'));

        return $this->json($this->mail->read($username, $accountId, $emailId, self::TEXT_MAX_BYTES));
    }
}
