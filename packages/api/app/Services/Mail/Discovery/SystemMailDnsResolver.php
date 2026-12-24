<?php

declare(strict_types=1);

namespace App\Services\Mail\Discovery;

use App\Services\Calendars\Imip\Dkim\SystemDnsTxtResolver;

/**
 * SRV and MX lookups through the system resolver (`dns_get_record`), like
 * {@see SystemDnsTxtResolver}. A failed
 * lookup answers like no record: discovery then tries its next source.
 */
final class SystemMailDnsResolver implements MailDnsResolver
{
    public function srv(string $name): array
    {
        $records = $this->records($name, DNS_SRV);
        usort($records, static fn (array $a, array $b): int => [(int) ($a['pri'] ?? 0), -(int) ($a['weight'] ?? 0)]
            <=> [(int) ($b['pri'] ?? 0), -(int) ($b['weight'] ?? 0)]);
        $out = [];
        foreach ($records as $record) {
            $target = rtrim(strtolower((string) ($record['target'] ?? '')), '.');
            $port = (int) ($record['port'] ?? 0);
            if (($record['type'] ?? null) === 'SRV' && $target !== '' && $port > 0 && $port <= 65535) {
                $out[] = ['target' => $target, 'port' => $port];
            }
        }

        return $out;
    }

    public function mx(string $domain): array
    {
        $records = array_values(array_filter(
            $this->records($domain, DNS_MX),
            static fn (array $record): bool => ($record['type'] ?? null) === 'MX',
        ));
        usort($records, static fn (array $a, array $b): int => (int) ($a['pri'] ?? 0) <=> (int) ($b['pri'] ?? 0));

        return array_values(array_filter(array_map(
            static fn (array $record): string => rtrim(strtolower((string) ($record['target'] ?? '')), '.'),
            $records,
        ), static fn (string $host): bool => $host !== ''));
    }

    /** @return list<array<string, mixed>> */
    private function records(string $name, int $type): array
    {
        try {
            $records = @dns_get_record($name.'.', $type);
        } catch (\Throwable) {
            return [];
        }

        return is_array($records) ? array_values(array_filter($records, 'is_array')) : [];
    }
}
