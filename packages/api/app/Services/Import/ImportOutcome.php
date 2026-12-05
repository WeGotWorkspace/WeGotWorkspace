<?php

declare(strict_types=1);

namespace App\Services\Import;

/**
 * What happened to one item: the four counts a job reports.
 */
final class ImportOutcome
{
    public const CREATED = 'created';

    public const ALREADY_THERE = 'alreadyThere';

    public const TOO_LARGE = 'tooLarge';

    public const FAILED = 'failed';

    private function __construct(
        public readonly string $status,
        public readonly ?string $code = null,
        public readonly ?string $message = null,
    ) {}

    public static function created(): self
    {
        return new self(self::CREATED);
    }

    public static function alreadyThere(): self
    {
        return new self(self::ALREADY_THERE);
    }

    public static function tooLarge(string $message): self
    {
        return new self(self::TOO_LARGE, 'tooLarge', $message);
    }

    public static function failed(string $message, ?string $code = null): self
    {
        return new self(self::FAILED, $code ?? 'failed', $message);
    }
}
