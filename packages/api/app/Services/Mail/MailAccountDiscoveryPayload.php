<?php

declare(strict_types=1);

namespace App\Services\Mail;

use App\Exceptions\ApiHttpException;
use App\Services\Mail\Discovery\MailDiscovery;
use App\Services\Mail\Discovery\MailDiscoveryResult;
use App\Services\Mail\Discovery\MailDomain;
use App\Services\Mail\Discovery\MailServerCandidate;
use Illuminate\Support\Facades\RateLimiter;

/**
 * `POST /mail/account/discover` and its Team twin: connect a mailbox from the
 * name, address and password alone (step 1), or from the two host names the
 * user typed (step 2). When both logins work the account is stored at once.
 * Otherwise the answer says why, with the best guess for the next step. The
 * password never appears in an answer or a log line.
 */
final class MailAccountDiscoveryPayload
{
    /** Discovery attempts per user per window; each one may make several logins. */
    private const PER_WINDOW = 8;

    private const WINDOW_SECONDS = 600;

    private const MAX_PASSWORD = 1024;

    public function __construct(
        private readonly MailDiscovery $discovery,
        private readonly MailAccountPayload $accounts,
    ) {}

    /** @return array<string, mixed> */
    public function discover(string $ownerType, string $ownerId, string $caller, #[\SensitiveParameter] mixed $payload): array
    {
        if (! is_array($payload)) {
            throw new ApiHttpException(400, 'Request body must be a JSON object.', 'bad_request');
        }
        $name = $this->text($payload['name'] ?? null, 'name', 255);
        $email = $this->email($payload['email'] ?? null);
        $password = $payload['password'] ?? null;
        if (! is_string($password) || $password === '' || strlen($password) > self::MAX_PASSWORD
            || preg_match('/[\x00-\x1f\x7f]/', $password) === 1) {
            throw new ApiHttpException(400, 'password is required.', 'bad_request');
        }
        $imapHost = $this->host($payload['imapHost'] ?? null, 'imapHost');
        $smtpHost = $this->host($payload['smtpHost'] ?? null, 'smtpHost');
        if (($imapHost === null) !== ($smtpHost === null)) {
            throw new ApiHttpException(400, 'imapHost and smtpHost go together.', 'bad_request');
        }
        $this->limit($caller);

        $result = $imapHost !== null && $smtpHost !== null
            ? $this->discovery->onHosts($email, $password, $imapHost, $smtpHost)
            : $this->discovery->discover($email, $password);
        $account = null;
        if ($result->outcome === MailDiscoveryResult::CONNECTED && $result->imap !== null && $result->smtp !== null) {
            $account = $this->accounts->storeVerified($ownerType, $ownerId, [
                'name' => $name,
                'email' => $email,
                'imap' => $this->server($result->imap, $password),
                'smtp' => [
                    ...$this->server($result->smtp, null),
                    'username' => $result->smtp->login === $result->imap->login ? null : $result->smtp->login,
                ],
            ])['account'];
        }

        return [
            'outcome' => $result->outcome,
            'account' => $account,
            'provider' => $result->outcome === MailDiscoveryResult::APP_PASSWORD && $result->provider !== null
                ? ['name' => $result->provider->name, 'helpUrl' => $result->provider->appPasswordHelpUrl]
                : null,
            'suggestion' => [
                'imap' => $this->suggestion($result->suggestedImap, $email),
                'smtp' => $this->suggestion($result->suggestedSmtp, $email),
            ],
        ];
    }

    /** @return array{host: string, port: int, security: string, username: string, password: ?string} */
    private function server(MailServerSettings $settings, #[\SensitiveParameter] ?string $password): array
    {
        return [
            'host' => $settings->host,
            'port' => $settings->port,
            'security' => $settings->security,
            'username' => $settings->login,
            'password' => $password,
        ];
    }

    /** @return array{host: string, port: int, security: string, username: string}|null */
    private function suggestion(?MailServerCandidate $candidate, string $email): ?array
    {
        return $candidate === null ? null : [
            'host' => $candidate->host,
            'port' => $candidate->port,
            'security' => $candidate->security,
            'username' => $candidate->username ?? $email,
        ];
    }

    private function limit(string $caller): void
    {
        $key = 'mail-account-discover:'.$caller;
        if (RateLimiter::tooManyAttempts($key, self::PER_WINDOW)) {
            throw new ApiHttpException(429, 'Too many requests.', 'rate_limited', [], ['Retry-After' => max(1, RateLimiter::availableIn($key))]);
        }
        RateLimiter::hit($key, self::WINDOW_SECONDS);
    }

    private function email(mixed $value): string
    {
        $email = $this->text($value, 'email', 320);
        if (filter_var($email, FILTER_VALIDATE_EMAIL) === false || ! MailDomain::isHostName(MailDomain::split($email)[1])) {
            throw new ApiHttpException(400, 'email must be an email address.', 'bad_request');
        }

        return $email;
    }

    private function host(mixed $value, string $field): ?string
    {
        if ($value === null || (is_string($value) && trim($value) === '')) {
            return null;
        }
        $host = strtolower($this->text($value, $field, 253));
        $ip = trim($host, '[]');
        if (filter_var($ip, FILTER_VALIDATE_IP) !== false) {
            return filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) !== false ? '['.$ip.']' : $ip;
        }
        if (! MailDomain::isHostName($host)) {
            throw new ApiHttpException(400, $field.' must be a host name or an IP address.', 'bad_request');
        }

        return $host;
    }

    private function text(mixed $value, string $field, int $max): string
    {
        if (! is_string($value) || trim($value) === '') {
            throw new ApiHttpException(400, $field.' is required.', 'bad_request');
        }
        $text = trim($value);
        if (strlen($text) > $max || preg_match('/[\x00-\x1f\x7f]/', $text) === 1 || ! mb_check_encoding($text, 'UTF-8')) {
            throw new ApiHttpException(400, $field.' is not valid.', 'bad_request');
        }

        return $text;
    }
}
