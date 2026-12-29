<?php

declare(strict_types=1);

namespace App\Services\Mail\Jmap;

use App\Models\MailAccount;
use App\Services\Jmap\JmapMethodException;
use App\Services\Mail\MailAccountAccess;

/** Maps a JMAP accountId (`mail-…`) to a mail account the caller may use. */
class MailJmapAccounts
{
    /** @var array<string, MailAccount|null> */
    private array $resolved = [];

    public function __construct(private readonly MailAccountAccess $access) {}

    public function accepts(string $username, string $accountId): bool
    {
        return $this->find($username, $accountId) !== null;
    }

    /** @param  array<string, mixed>  $args */
    public function account(string $username, array $args): MailAccount
    {
        $accountId = $args['accountId'] ?? null;
        $account = is_string($accountId) ? $this->find($username, $accountId) : null;
        if ($account === null) {
            throw new JmapMethodException('accountNotFound');
        }

        return $account;
    }

    /** A new request asks again: who may use a Team mailbox changes when someone leaves the Team. */
    public function forget(): void
    {
        $this->resolved = [];
    }

    private function find(string $username, string $accountId): ?MailAccount
    {
        if (! str_starts_with($accountId, 'mail-')) {
            return null;
        }
        $key = $username."\0".$accountId;
        if (! array_key_exists($key, $this->resolved)) {
            $this->resolved[$key] = $this->access->usable($username, $accountId);
        }

        return $this->resolved[$key];
    }
}
