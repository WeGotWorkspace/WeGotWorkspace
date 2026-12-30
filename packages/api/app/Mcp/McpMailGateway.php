<?php

declare(strict_types=1);

namespace App\Mcp;

use App\Models\MailMailbox;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\EmailGetMethod;
use App\Services\Jmap\Methods\EmailQueryMethod;
use App\Services\Jmap\Methods\EmailSetMethod;
use App\Services\Jmap\Methods\EmailSubmissionSetMethod;
use App\Services\Jmap\Methods\IdentityGetMethod;
use App\Services\Jmap\Methods\MailboxGetMethod;
use App\Services\Mail\Jmap\MailJmapAccounts;
use App\Services\Mail\Jmap\MailJmapIds;
use App\Services\Mail\MailAccountAccess;
use App\Services\Mail\Mime\HtmlText;

/**
 * The MCP mail tools over the JMAP mail layer (#401): the same Mailbox/get, Email/query,
 * Email/get, Email/set and EmailSubmission/set the Mail app calls, so access (personal and
 * Team accounts), freshness, provider search and the Sent copy behave the same. Search is the
 * index plus the provider's own search; nothing here keeps a text index of mail.
 */
final class McpMailGateway
{
    private const SEARCH_PROPERTIES = ['id', 'threadId', 'mailboxIds', 'keywords', 'receivedAt', 'from', 'to', 'subject', 'preview', 'hasAttachment'];

    private const READ_PROPERTIES = ['id', 'threadId', 'mailboxIds', 'keywords', 'receivedAt', 'sentAt', 'messageId', 'from', 'to', 'cc', 'replyTo', 'subject', 'hasAttachment', 'textBody', 'attachments', 'bodyValues', 'bodyStructure'];

    public function __construct(
        private readonly MailAccountAccess $access,
        private readonly MailJmapAccounts $mailAccounts,
        private readonly MailboxGetMethod $mailboxGet,
        private readonly EmailQueryMethod $emailQuery,
        private readonly EmailGetMethod $emailGet,
        private readonly EmailSetMethod $emailSet,
        private readonly EmailSubmissionSetMethod $submissionSet,
    ) {}

    /**
     * The mail accounts the user may use: the personal one first, then Team accounts.
     *
     * @return list<array{accountId: string, kind: string, email: string, displayName: string, teamName: ?string}>
     */
    public function accounts(string $username): array
    {
        $out = [];
        foreach ($this->access->usableAccounts($username) as ['account' => $account, 'teamName' => $teamName]) {
            $out[] = [
                'accountId' => (string) $account->jmap_id,
                'kind' => $account->isTeam() ? 'team' : 'personal',
                'email' => (string) $account->email,
                'displayName' => (string) $account->display_name,
                'teamName' => $teamName,
            ];
        }

        return $out;
    }

    /** The requested account id, or the user's personal account (else their first account). */
    public function accountId(string $username, ?string $requested): string
    {
        $requested = trim((string) $requested);
        if ($requested !== '') {
            return $requested;
        }
        $accounts = $this->accounts($username);
        if ($accounts === []) {
            throw new \InvalidArgumentException('No mail account is connected. Connect one in Mail first.');
        }

        return $accounts[0]['accountId'];
    }

    /** @return array<string, mixed> */
    public function mailboxes(string $username, string $accountId): array
    {
        $result = $this->call(fn (): array => $this->mailboxGet->handle($username, ['accountId' => $accountId, 'ids' => null]));
        $list = [];
        foreach ($result['list'] as $mailbox) {
            $list[] = array_intersect_key($mailbox, array_flip(['id', 'name', 'parentId', 'role', 'totalEmails', 'unreadEmails']));
        }

        return ['accountId' => $result['accountId'], 'mailboxes' => $list];
    }

    /**
     * Email/query, then the metadata of the page it found (no bodies).
     *
     * @param  array<string, mixed>|null  $filter
     * @return array<string, mixed>
     */
    public function search(string $username, string $accountId, ?array $filter, int $position, int $limit): array
    {
        $query = $this->call(fn (): array => $this->emailQuery->handle($username, [
            'accountId' => $accountId,
            'filter' => $filter,
            'position' => $position,
            'limit' => $limit,
            'calculateTotal' => true,
        ]));
        $emails = [];
        if ($query['ids'] !== []) {
            $emails = $this->call(fn (): array => $this->emailGet->handle($username, [
                'accountId' => $accountId,
                'ids' => $query['ids'],
                'properties' => self::SEARCH_PROPERTIES,
            ]))['list'];
        }
        $out = [
            'accountId' => $query['accountId'],
            'position' => $query['position'],
            'total' => $query['total'] ?? count($query['ids']),
            'emails' => $emails,
        ];
        if (($query['searchIncomplete'] ?? false) === true) {
            // The provider's search did not finish: these are what the index found.
            $out['searchIncomplete'] = true;
        }

        return $out;
    }

    /**
     * One message: metadata, its text (HTML-only mail as plain text) capped at $maxBytes, and
     * the attachment list (names and sizes, never the content).
     *
     * @return array<string, mixed>
     */
    public function read(string $username, string $accountId, string $emailId, int $maxBytes): array
    {
        $result = $this->call(fn (): array => $this->emailGet->handle($username, [
            'accountId' => $accountId,
            'ids' => [$emailId],
            'properties' => self::READ_PROPERTIES,
            'fetchTextBodyValues' => true,
            'maxBodyValueBytes' => $maxBytes,
        ]));
        $email = $result['list'][0] ?? null;
        if (! is_array($email)) {
            throw new \InvalidArgumentException('Email not found.');
        }
        if (($email['bodyStructure'] ?? null) === null) {
            // Email/get answers a null bodyStructure only when the raw message could not be fetched.
            throw new \RuntimeException('Email body is not available.');
        }
        $values = (array) ($email['bodyValues'] ?? []);
        $text = '';
        $truncated = false;
        foreach ($email['textBody'] ?? [] as $part) {
            $value = $values[$part['partId'] ?? ''] ?? null;
            if (! is_array($value)) {
                continue;
            }
            $body = (string) $value['value'];
            $text .= ($text === '' ? '' : "\n\n").(($part['type'] ?? '') === 'text/html' ? HtmlText::toText($body) : $body);
            $truncated = $truncated || ($value['isTruncated'] ?? false) === true;
        }
        if (strlen($text) > $maxBytes) {
            $text = mb_strcut($text, 0, $maxBytes, 'UTF-8');
            $truncated = true;
        }
        $attachments = [];
        foreach ($email['attachments'] ?? [] as $part) {
            $attachments[] = array_intersect_key($part, array_flip(['name', 'type', 'size']));
        }
        unset($email['textBody'], $email['bodyValues'], $email['bodyStructure']);

        return [
            'accountId' => $result['accountId'],
            ...$email,
            'attachments' => $attachments,
            'text' => $text,
            'truncated' => $truncated,
        ];
    }

    /**
     * Store the message as a draft, send it, and file it in Sent: the Mail app's own send.
     *
     * @param  array{to: list<string>, cc: list<string>, bcc: list<string>, subject: string, text: string}  $message
     * @return array<string, mixed>
     */
    public function send(string $username, string $accountId, array $message): array
    {
        $account = $this->call(fn () => $this->mailAccounts->account($username, ['accountId' => $accountId]));
        // Result unused: Mailbox/get refreshes the index so the Drafts and Sent rows below exist.
        $this->mailboxes($username, $accountId);
        $drafts = $this->mailboxOfRole($account->id, 'drafts');
        $sent = $this->mailboxOfRole($account->id, 'sent');
        $store = $drafts ?? $sent;
        if ($store === null) {
            throw new \RuntimeException('This mail account has no Drafts or Sent folder to send from.');
        }
        $addresses = static fn (array $list): array => array_map(static fn (string $email): array => ['email' => $email], $list);
        $draft = array_filter([
            'mailboxIds' => [$store => true],
            'keywords' => ['$draft' => true, '$seen' => true],
            'from' => [['name' => (string) $account->display_name, 'email' => (string) $account->email]],
            'to' => $addresses($message['to']),
            'cc' => $addresses($message['cc']),
            'bcc' => $addresses($message['bcc']),
            'subject' => $message['subject'],
            'textBody' => [['partId' => 't', 'type' => 'text/plain']],
            'bodyValues' => ['t' => ['value' => $message['text']]],
        ], static fn (mixed $value): bool => $value !== []);
        $created = $this->call(fn (): array => $this->emailSet->handle($username, ['accountId' => $accountId, 'create' => ['d' => $draft]]));
        $emailId = $created['created']['d']['id'] ?? null;
        if (! is_string($emailId)) {
            throw new \RuntimeException('The message could not be stored: '.self::setError($created['notCreated']['d'] ?? null));
        }
        $move = ['keywords/$draft' => null];
        if ($drafts !== null && $sent !== null) {
            $move = ['mailboxIds/'.$drafts => null, 'mailboxIds/'.$sent => true, 'keywords/$draft' => null];
        }
        $submitted = $this->call(fn (): array => $this->submissionSet->handle($username, [
            'accountId' => $accountId,
            'create' => ['s' => ['identityId' => IdentityGetMethod::ID, 'emailId' => $emailId]],
            'onSuccessUpdateEmail' => ['#s' => $move],
        ]));
        $this->submissionSet->takeImplicitResponses();
        $submission = $submitted['created']['s'] ?? null;
        if (! is_array($submission)) {
            // The draft stays in Drafts, so the user can fix and send it in Mail.
            throw new \RuntimeException('Sending failed: '.self::setError($submitted['notCreated']['s'] ?? null).' The message was kept as a draft.');
        }

        return [
            'ok' => true,
            'accountId' => $accountId,
            'emailId' => $emailId,
            'submissionId' => $submission['id'],
            'sentAt' => $submission['sendAt'],
        ];
    }

    private function mailboxOfRole(int $accountRowId, string $role): ?string
    {
        $id = MailMailbox::query()->where('account_id', $accountRowId)->where('role', $role)->orderBy('sort_order')->value('id');

        return $id === null ? null : MailJmapIds::id(MailJmapIds::MAILBOX, (int) $id);
    }

    private static function setError(mixed $error): string
    {
        if (! is_array($error)) {
            return 'unknown error.';
        }

        return (string) ($error['description'] ?? $error['type'] ?? 'unknown error.');
    }

    /**
     * @template T
     *
     * @param  callable(): T  $work
     * @return T
     */
    private function call(callable $work): mixed
    {
        try {
            return $work();
        } catch (JmapMethodException $e) {
            $args = $e->errorArgs();
            if ($args['type'] === 'accountNotFound') {
                throw new \InvalidArgumentException('Mail account not found.');
            }

            throw new \InvalidArgumentException((string) ($args['description'] ?? $args['type']));
        }
    }
}
