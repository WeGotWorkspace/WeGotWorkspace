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
final class MailboxListTool extends WgwMcpTool
{
    protected string $name = 'mailbox_list';

    protected string $description = 'List the mail accounts the signed-in user may use (personal and Team) and the folders of one of them (default: the personal account).';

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
            'accountId' => $schema->string()->description('Mail account id (mail-…) whose folders to list. Default: the personal account.'),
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
        return ['accountId' => (string) $request->get('accountId', '')];
    }

    protected function run(Request $request): Response
    {
        $username = (string) $this->user()->username;
        $accounts = $this->mail->accounts($username);
        if ($accounts === []) {
            return $this->json(['accounts' => [], 'accountId' => null, 'mailboxes' => []]);
        }
        $accountId = $this->mail->accountId($username, $request->get('accountId'));

        return $this->json(['accounts' => $accounts, ...$this->mail->mailboxes($username, $accountId)]);
    }
}
