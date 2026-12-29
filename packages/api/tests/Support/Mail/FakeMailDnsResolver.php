<?php

declare(strict_types=1);

namespace Tests\Support\Mail;

use App\Services\Mail\Discovery\MailDnsResolver;

/** SRV and MX answers for discovery tests; every lookup is recorded. */
final class FakeMailDnsResolver implements MailDnsResolver
{
    /** @var array<string, list<array{target: string, port: int}>> */
    public array $srv = [];

    /** @var array<string, list<string>> */
    public array $mx = [];

    /** @var list<string> */
    public array $lookups = [];

    public function srv(string $name): array
    {
        $this->lookups[] = 'SRV '.$name;

        return $this->srv[$name] ?? [];
    }

    public function mx(string $domain): array
    {
        $this->lookups[] = 'MX '.$domain;

        return $this->mx[$domain] ?? [];
    }
}
