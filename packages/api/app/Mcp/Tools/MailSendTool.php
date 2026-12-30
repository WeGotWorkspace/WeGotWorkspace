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
use Laravel\Mcp\Server\Tools\Annotations\IsDestructive;

/** Sends as the signed-in user: the message goes out from the account's own address and is filed in Sent. */
#[IsDestructive]
final class MailSendTool extends WgwMcpTool
{
    protected string $name = 'mail_send';

    protected string $description = 'Send a plain-text email as the signed-in user from a mail account they may use (default: the personal account). Sent mail cannot be recalled. The message is filed in Sent.';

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
            'accountId' => $schema->string()->description('Mail account id (mail-…) to send from. Default: the personal account.'),
            'to' => $schema->array()->items($schema->string())->required()->description('Recipient email addresses'),
            'cc' => $schema->array()->items($schema->string())->description('Cc email addresses'),
            'bcc' => $schema->array()->items($schema->string())->description('Bcc email addresses'),
            'subject' => $schema->string()->required()->description('Subject'),
            'text' => $schema->string()->required()->description('Plain-text body'),
        ];
    }

    protected function requiredScope(): string
    {
        return McpScopes::MAIL_SEND;
    }

    protected function accessMode(): string
    {
        return 'write';
    }

    protected function target(Request $request): array
    {
        $count = static fn (mixed $list): int => is_array($list) ? count($list) : 0;

        // Who and how many, never the content.
        return [
            'accountId' => (string) $request->get('accountId', ''),
            'recipients' => $count($request->get('to')) + $count($request->get('cc')) + $count($request->get('bcc')),
        ];
    }

    protected function run(Request $request): Response
    {
        $validated = $request->validate([
            'accountId' => ['nullable', 'string'],
            'to' => ['required', 'array', 'min:1', 'max:100'],
            'to.*' => ['required', 'string', 'email:rfc'],
            'cc' => ['nullable', 'array', 'max:100'],
            'cc.*' => ['string', 'email:rfc'],
            'bcc' => ['nullable', 'array', 'max:100'],
            'bcc.*' => ['string', 'email:rfc'],
            'subject' => ['required', 'string', 'max:998'],
            'text' => ['required', 'string'],
        ]);
        $this->assertTextWithinCap((string) $validated['text']);
        $username = (string) $this->user()->username;
        $accountId = $this->mail->accountId($username, $validated['accountId'] ?? null);

        return $this->json($this->mail->send($username, $accountId, [
            'to' => array_values($validated['to']),
            'cc' => array_values($validated['cc'] ?? []),
            'bcc' => array_values($validated['bcc'] ?? []),
            'subject' => (string) $validated['subject'],
            'text' => (string) $validated['text'],
        ]));
    }
}
