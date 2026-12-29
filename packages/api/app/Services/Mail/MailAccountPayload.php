<?php

declare(strict_types=1);

namespace App\Services\Mail;

use App\Exceptions\ApiHttpException;
use App\Models\MailAccount;
use App\Services\Imap\ImapEndpoint;
use App\Services\Imap\ImapException;
use App\Services\Mail\Attachments\MailAccountDriveFolder;

/**
 * REST shape of a mail account (`/mail/account`, `/teams/{teamSlug}/mail/account`).
 * Passwords are write-only: responses only say whether one is stored. Saving
 * logs in to IMAP and SMTP first, so a wrong password or host is reported at
 * once and nothing is stored.
 *
 * @phpstan-type Fields array{display_name: string, email: string, imap_host: string, imap_port: int, imap_security: string, imap_login: string, smtp_host: string, smtp_port: int, smtp_security: string, smtp_login: ?string}
 * @phpstan-type Prepared array{imap: MailServerSettings, smtp: MailServerSettings, fields: Fields, imapPassword: ?string, smtpPassword: ?string, smtpPasswordGiven: bool}
 */
final class MailAccountPayload
{
    private const MAX_HOST = 255;

    private const MAX_LOGIN = 320;

    private const MAX_PASSWORD = 1024;

    private const MAX_NAME = 255;

    public function __construct(
        private readonly MailAccountStore $store,
        private readonly MailImapSessions $imap,
        private readonly MailSmtpGateway $smtp,
        private readonly MailAccountLogins $logins,
        private readonly MailAccountDriveFolder $driveFolder,
    ) {}

    /** @return array{account: array<string, mixed>|null} */
    public function show(string $ownerType, string $ownerId): array
    {
        $account = $this->store->find($ownerType, $ownerId);

        return ['account' => $account !== null ? $this->present($account) : null];
    }

    /** @return array{account: array<string, mixed>|null} */
    public function update(string $ownerType, string $ownerId, mixed $payload): array
    {
        $prepared = $this->prepare($ownerType, $ownerId, $payload);
        $this->connectionTest($ownerType, $ownerId, $prepared['imap'], $prepared['smtp']);
        $this->persist($ownerType, $ownerId, $prepared);

        return $this->show($ownerType, $ownerId);
    }

    /**
     * Store settings whose logins discovery just made with these exact servers and
     * password ({@see MailAccountDiscoveryPayload}): validated like {@see update()},
     * without logging in a second time.
     *
     * @return array{account: array<string, mixed>|null}
     */
    public function storeVerified(string $ownerType, string $ownerId, #[\SensitiveParameter] mixed $payload): array
    {
        $this->persist($ownerType, $ownerId, $this->prepare($ownerType, $ownerId, $payload));

        return $this->show($ownerType, $ownerId);
    }

    /** @param  Prepared  $prepared */
    private function persist(string $ownerType, string $ownerId, array $prepared): void
    {
        $this->store->save($ownerType, $ownerId, $prepared['fields'], $prepared['imapPassword'], $prepared['smtpPassword'], $prepared['smtpPasswordGiven']);
    }

    /**
     * Validated fields, the passwords to store, and the logins to test with.
     *
     * @return Prepared
     */
    private function prepare(string $ownerType, string $ownerId, mixed $payload): array
    {
        if (! is_array($payload)) {
            throw new ApiHttpException(400, 'Request body must be a JSON object.', 'bad_request');
        }
        $imapIn = $payload['imap'] ?? null;
        $smtpIn = $payload['smtp'] ?? null;
        if (! is_array($imapIn) || ! is_array($smtpIn)) {
            throw new ApiHttpException(400, 'imap and smtp are required objects.', 'bad_request');
        }
        $existing = $this->store->find($ownerType, $ownerId);
        $fields = [
            'display_name' => $this->text($payload['name'] ?? null, 'name', self::MAX_NAME, true),
            'email' => $this->email($payload['email'] ?? null),
            'imap_host' => $this->host($imapIn['host'] ?? null, 'imap.host'),
            'imap_security' => $this->security($imapIn['security'] ?? null, 'imap.security'),
            'imap_login' => $this->text($imapIn['username'] ?? null, 'imap.username', self::MAX_LOGIN, true),
            'smtp_host' => $this->host($smtpIn['host'] ?? null, 'smtp.host'),
            'smtp_security' => $this->security($smtpIn['security'] ?? null, 'smtp.security'),
            'smtp_login' => $this->optionalText($smtpIn['username'] ?? null, 'smtp.username', self::MAX_LOGIN),
        ];
        $fields['imap_port'] = $this->port($imapIn['port'] ?? null, $fields['imap_security'] === 'ssl' ? 993 : 143, 'imap.port');
        $fields['smtp_port'] = $this->port($smtpIn['port'] ?? null, $fields['smtp_security'] === 'ssl' ? 465 : 587, 'smtp.port');

        $imapPassword = $this->password($imapIn['password'] ?? null, 'imap.password');
        $smtpPasswordGiven = array_key_exists('password', $smtpIn);
        $smtpPassword = $this->password($smtpIn['password'] ?? null, 'smtp.password');
        if ($existing === null) {
            if ($imapPassword === null) {
                throw new ApiHttpException(400, 'imap.password is required.', 'bad_request');
            }
            $imapLoginPassword = $imapPassword;
            $smtpLoginPassword = $smtpPassword ?? $imapPassword;
        } else {
            if ($imapPassword === null
                && ($existing->imap_host !== $fields['imap_host'] || $existing->imap_port !== $fields['imap_port']
                    || $existing->smtp_host !== $fields['smtp_host'] || $existing->smtp_port !== $fields['smtp_port'])) {
                throw new ApiHttpException(400, 'imap.password is required when a host or port changes.', 'bad_request');
            }
            // A separately stored SMTP password only ever goes to the host it was saved for.
            if (! $smtpPasswordGiven && (string) $existing->smtp_password_enc !== ''
                && ($existing->smtp_host !== $fields['smtp_host'] || $existing->smtp_port !== $fields['smtp_port'])) {
                throw new ApiHttpException(400, 'smtp.password is required when the SMTP host or port changes.', 'bad_request');
            }
            $imapLoginPassword = $imapPassword ?? $this->store->imap($existing)->password;
            $smtpLoginPassword = $smtpPassword ?? ($smtpPasswordGiven ? $imapLoginPassword : (
                (string) $existing->smtp_password_enc !== '' ? $this->store->smtp($existing)->password : $imapLoginPassword
            ));
        }

        return [
            'imap' => new MailServerSettings($fields['imap_host'], $fields['imap_port'], $fields['imap_security'], $fields['imap_login'], $imapLoginPassword),
            'smtp' => new MailServerSettings($fields['smtp_host'], $fields['smtp_port'], $fields['smtp_security'], $fields['smtp_login'] ?? $fields['imap_login'], $smtpLoginPassword),
            'fields' => $fields,
            'imapPassword' => $imapPassword,
            'smtpPassword' => $smtpPassword,
            'smtpPasswordGiven' => $smtpPasswordGiven,
        ];
    }

    /** @return array{account: array<string, mixed>|null} */
    public function test(string $ownerType, string $ownerId): array
    {
        $account = $this->store->find($ownerType, $ownerId);
        if ($account === null) {
            throw new ApiHttpException(404, 'No mail account is connected.', 'not_found');
        }
        try {
            $this->connectionTest($ownerType, $ownerId, $this->store->imap($account), $this->store->smtp($account));
        } catch (ApiHttpException $exception) {
            if ($exception->getStatusCode() === 422) {
                $this->store->markNeedsAttention($account, (string) $exception->errorCode());
            }
            throw $exception;
        }
        $this->store->markOk($account);

        return $this->show($ownerType, $ownerId);
    }

    /**
     * The Drive folder attachments of this mailbox save into: `{folderId}` (a folder the caller
     * sees in the mailbox's own Drive) or `{folderId: null}` for "Mail attachments".
     *
     * @return array{account: array<string, mixed>|null}
     */
    public function chooseDriveFolder(string $ownerType, string $ownerId, string $username, mixed $payload): array
    {
        if (! is_array($payload) || ! array_key_exists('folderId', $payload)) {
            throw new ApiHttpException(400, 'folderId is required (a folder id, or null).', 'bad_request');
        }
        $folderId = $payload['folderId'];
        if ($folderId !== null && (! is_string($folderId) || $folderId === '' || strlen($folderId) > 64)) {
            throw new ApiHttpException(400, 'folderId must be a folder id or null.', 'bad_request');
        }
        $account = $this->store->find($ownerType, $ownerId);
        if ($account === null) {
            throw new ApiHttpException(404, 'No mail account is connected.', 'not_found');
        }
        $this->driveFolder->choose($username, $account, $folderId);

        return ['account' => $this->present($account)];
    }

    public function delete(string $ownerType, string $ownerId): void
    {
        $this->store->deleteOwner($ownerType, $ownerId);
    }

    /** @return array<string, mixed> */
    public function present(MailAccount $account): array
    {
        return [
            'accountId' => $account->jmap_id,
            'kind' => $account->isTeam() ? 'team' : 'personal',
            'teamSlug' => $account->isTeam() ? $account->owner_id : null,
            'name' => $account->display_name,
            'email' => $account->email,
            'imap' => [
                'host' => $account->imap_host,
                'port' => $account->imap_port,
                'security' => $account->imap_security,
                'username' => $account->imap_login,
            ],
            'smtp' => [
                'host' => $account->smtp_host,
                'port' => $account->smtp_port,
                'security' => $account->smtp_security,
                'username' => $account->smtp_login,
            ],
            'passwordSet' => $account->imap_password_enc !== '',
            'smtpPasswordSet' => (string) $account->smtp_password_enc !== '',
            'status' => $account->status === MailAccount::STATUS_OK ? 'ok' : 'needs_attention',
            'lastError' => $account->last_error_code,
            'lastFetchedAt' => $account->last_fetched_at !== null && $account->last_fetched_at > 0
                ? gmdate('Y-m-d\TH:i:s\Z', $account->last_fetched_at)
                : null,
            'driveFolder' => $this->driveFolder->describe($account),
        ];
    }

    private function connectionTest(string $ownerType, string $ownerId, MailServerSettings $imap, MailServerSettings $smtp): void
    {
        $wait = $this->logins->take($ownerType, $ownerId);
        if ($wait !== null) {
            throw new ApiHttpException(429, 'Too many requests.', 'rate_limited', [], ['Retry-After' => $wait]);
        }
        try {
            $client = $this->imap->connectWith($imap);
            $client->logout();
        } catch (ImapException $exception) {
            throw new ApiHttpException(422, $this->imapSentence($exception->errorCode), $exception->errorCode);
        }
        try {
            $this->smtp->verify($smtp);
        } catch (MailSmtpException $exception) {
            throw new ApiHttpException(422, $exception->getMessage(), $exception->errorCode);
        }
    }

    private function imapSentence(string $code): string
    {
        return match ($code) {
            ImapException::AUTH_FAILED => 'The mail server did not accept this username and password.',
            ImapException::TLS_FAILED => 'A secure connection to the mail server failed.',
            ImapException::HOST_NOT_ALLOWED => 'This mail server address is not allowed.',
            default => 'Could not connect to the mail server.',
        };
    }

    private function host(mixed $value, string $field): string
    {
        $host = strtolower($this->text($value, $field, self::MAX_HOST, true));
        if (preg_match('/^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)$/', $host) !== 1) {
            throw new ApiHttpException(400, $field.' must be a host name or an IP address.', 'bad_request');
        }

        return $host;
    }

    private function security(mixed $value, string $field): string
    {
        if (! is_string($value) || ! in_array($value, [ImapEndpoint::SECURITY_SSL, ImapEndpoint::SECURITY_STARTTLS], true)) {
            throw new ApiHttpException(400, $field.' must be ssl or starttls.', 'bad_request');
        }

        return $value;
    }

    private function port(mixed $value, int $default, string $field): int
    {
        if ($value === null) {
            return $default;
        }
        if (! is_int($value) || $value < 1 || $value > 65535) {
            throw new ApiHttpException(400, $field.' must be a number from 1 to 65535.', 'bad_request');
        }

        return $value;
    }

    private function email(mixed $value): string
    {
        $email = $this->text($value, 'email', self::MAX_LOGIN, true);
        if (filter_var($email, FILTER_VALIDATE_EMAIL) === false) {
            throw new ApiHttpException(400, 'email must be an email address.', 'bad_request');
        }

        return $email;
    }

    private function password(mixed $value, string $field): ?string
    {
        if ($value === null || $value === '') {
            return null;
        }

        return $this->text($value, $field, self::MAX_PASSWORD, false);
    }

    private function optionalText(mixed $value, string $field, int $max): ?string
    {
        if ($value === null || (is_string($value) && trim($value) === '')) {
            return null;
        }

        return $this->text($value, $field, $max, true);
    }

    private function text(mixed $value, string $field, int $max, bool $trim): string
    {
        if (! is_string($value)) {
            throw new ApiHttpException(400, $field.' must be a string.', 'bad_request');
        }
        $text = $trim ? trim($value) : $value;
        if ($text === '') {
            throw new ApiHttpException(400, $field.' is required.', 'bad_request');
        }
        if (strlen($text) > $max || preg_match('/[\x00-\x1f\x7f]/', $text) === 1 || ! mb_check_encoding($text, 'UTF-8')) {
            throw new ApiHttpException(400, $field.' is not valid.', 'bad_request');
        }

        return $text;
    }
}
