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

/**
 * Email/query over the server index plus the provider's own search, like the Mail app: a word
 * deep in a body is found by the mail server, never by a text index on this server. When the
 * provider's search could not finish, the answer says `searchIncomplete: true`.
 */
#[IsReadOnly]
final class MailSearchTool extends WgwMcpTool
{
    protected string $name = 'mail_search';

    protected string $description = 'Search or list messages in a mail account the signed-in user may use, newest first. Without conditions lists the latest mail. searchIncomplete: true means the mail server\'s search did not finish and only indexed matches are listed.';

    private const DEFAULT_LIMIT = 20;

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
            'query' => $schema->string()->description('Words anywhere in the message (subject, addresses, body)'),
            'mailboxId' => $schema->string()->description('Only this folder (id from mailbox_list)'),
            'from' => $schema->string()->description('Sender name or address contains'),
            'to' => $schema->string()->description('Recipient name or address contains'),
            'subject' => $schema->string()->description('Subject contains'),
            'after' => $schema->string()->description('Received at or after (ISO 8601 UTC)'),
            'before' => $schema->string()->description('Received before (ISO 8601 UTC)'),
            'unread' => $schema->boolean()->description('Only unread messages'),
            'position' => $schema->integer()->min(0)->description('Index of the first result (default 0)'),
            'limit' => $schema->integer()->min(1)->max(100)->description('Max results (default 20)'),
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
        // Search words stay out of the audit log: they can quote private mail.
        return [
            'accountId' => (string) $request->get('accountId', ''),
            'mailboxId' => (string) $request->get('mailboxId', ''),
        ];
    }

    protected function run(Request $request): Response
    {
        $validated = $request->validate([
            'accountId' => ['nullable', 'string'],
            'query' => ['nullable', 'string', 'max:512'],
            'mailboxId' => ['nullable', 'string'],
            'from' => ['nullable', 'string', 'max:512'],
            'to' => ['nullable', 'string', 'max:512'],
            'subject' => ['nullable', 'string', 'max:512'],
            'after' => ['nullable', 'date'],
            'before' => ['nullable', 'date'],
            'unread' => ['nullable', 'boolean'],
            'position' => ['nullable', 'integer', 'min:0'],
            'limit' => ['nullable', 'integer', 'min:1', 'max:100'],
        ]);
        $username = (string) $this->user()->username;
        $accountId = $this->mail->accountId($username, $validated['accountId'] ?? null);

        return $this->json($this->mail->search(
            $username,
            $accountId,
            $this->filter($validated),
            (int) ($validated['position'] ?? 0),
            (int) ($validated['limit'] ?? self::DEFAULT_LIMIT),
        ));
    }

    /**
     * @param  array<string, mixed>  $validated
     * @return array<string, mixed>|null
     */
    private function filter(array $validated): ?array
    {
        $conditions = [];
        $text = static fn (string $key): ?string => isset($validated[$key]) && trim((string) $validated[$key]) !== '' ? trim((string) $validated[$key]) : null;
        foreach (['query' => 'text', 'mailboxId' => 'inMailbox', 'from' => 'from', 'to' => 'to', 'subject' => 'subject'] as $input => $condition) {
            $value = $text($input);
            if ($value !== null) {
                $conditions[] = [$condition => $value];
            }
        }
        foreach (['after', 'before'] as $key) {
            $value = $text($key);
            if ($value !== null) {
                $conditions[] = [$key => gmdate('Y-m-d\TH:i:s\Z', (int) strtotime($value))];
            }
        }
        if (($validated['unread'] ?? false) === true) {
            $conditions[] = ['notKeyword' => '$seen'];
        }

        return match (count($conditions)) {
            0 => null,
            1 => $conditions[0],
            default => ['operator' => 'AND', 'conditions' => $conditions],
        };
    }
}
