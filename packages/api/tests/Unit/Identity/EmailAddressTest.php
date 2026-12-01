<?php

declare(strict_types=1);

namespace Tests\Unit\Identity;

use App\Services\Identity\EmailAddress;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

final class EmailAddressTest extends TestCase
{
    /**
     * @return array<string, array{0: mixed, 1: string|null}>
     */
    public static function cases(): array
    {
        return [
            'plain' => ['bob@example.test', 'bob@example.test'],
            'case variant' => ['Bob@Example.TEST', 'bob@example.test'],
            'surrounding whitespace' => ["  bob@example.test\t", 'bob@example.test'],
            'empty string' => ['', null],
            'whitespace only' => ['   ', null],
            'null' => [null, null],
            'not a string' => [42, null],
        ];
    }

    #[DataProvider('cases')]
    public function test_normalize(mixed $input, ?string $expected): void
    {
        $this->assertSame($expected, EmailAddress::normalize($input));
    }
}
