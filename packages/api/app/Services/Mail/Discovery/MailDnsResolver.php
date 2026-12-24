<?php

declare(strict_types=1);

namespace App\Services\Mail\Discovery;

/**
 * The DNS lookups mail discovery makes about the address domain. Tests use a
 * fake; {@see SystemMailDnsResolver} asks the system resolver.
 */
interface MailDnsResolver
{
    /**
     * SRV records of `$name`, best first (lowest priority, then highest weight).
     * A target of `.` (service not offered) is left out.
     *
     * @return list<array{target: string, port: int}>
     */
    public function srv(string $name): array;

    /**
     * MX hosts of `$domain`, best first.
     *
     * @return list<string>
     */
    public function mx(string $domain): array;
}
