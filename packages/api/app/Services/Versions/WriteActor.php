<?php

declare(strict_types=1);

namespace App\Services\Versions;

/** Who wrote file content: a principal id (username). Recorded as "saved by". */
final readonly class WriteActor
{
    public function __construct(public string $principalId) {}

    /** @param  array{username: string, role?: string}  $principal */
    public static function fromPrincipal(array $principal): self
    {
        return new self((string) $principal['username']);
    }

    public static function fromUsername(?string $username): ?self
    {
        return $username === null || $username === '' ? null : new self($username);
    }
}
