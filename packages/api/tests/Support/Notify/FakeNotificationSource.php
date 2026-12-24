<?php

declare(strict_types=1);

namespace Tests\Support\Notify;

use App\Services\Notify\NotificationSource;

/**
 * A source for `chat.message_posted` rows that carry a `fakeRef`: resolves
 * each to the facts in `$sources[fakeRef]`, a missing ref to gone, and the
 * ref `throws` by throwing. Records each call as [reader, row count].
 */
final class FakeNotificationSource implements NotificationSource
{
    /** @var list<array{0: string, 1: int}> */
    public array $calls = [];

    /**
     * @param  array<string, array<string, mixed>>  $sources
     */
    public function __construct(private readonly array $sources = []) {}

    public function kinds(): array
    {
        return ['chat.message_posted'];
    }

    public function handles(array $data): bool
    {
        return isset($data['fakeRef']);
    }

    public function references(array $facts): array
    {
        return $facts;
    }

    public function resolve(string $reader, array $rows): array
    {
        $this->calls[] = [$reader, count($rows)];
        $out = [];
        foreach ($rows as $row) {
            $ref = (string) (is_array($row->data) ? ($row->data['fakeRef'] ?? '') : '');
            if ($ref === 'throws') {
                throw new \RuntimeException('source unavailable');
            }
            $out[(string) $row->id] = $this->sources[$ref] ?? null;
        }

        return $out;
    }
}
