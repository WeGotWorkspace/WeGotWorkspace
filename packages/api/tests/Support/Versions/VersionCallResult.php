<?php

declare(strict_types=1);

namespace Tests\Support\Versions;

use Illuminate\Support\Arr;
use PHPUnit\Framework\Assert;

/**
 * One FileVersion method answer, read like the REST response it replaced
 * (#3225): `status()` is 200 for an answer, else the method error's
 * `status`; `json()` reads the answer or the error arguments.
 */
final class VersionCallResult
{
    /** @param  array<string, mixed>  $body */
    public function __construct(private readonly bool $failed, private readonly array $body) {}

    public function status(): int
    {
        return $this->failed ? (int) ($this->body['status'] ?? 500) : 200;
    }

    public function json(?string $path = null): mixed
    {
        return $path === null ? $this->body : Arr::get($this->body, $path);
    }

    public function assertStatus(int $status): self
    {
        Assert::assertSame($status, $this->status(), (string) json_encode($this->body));

        return $this;
    }

    public function assertOk(): self
    {
        return $this->assertStatus(200);
    }

    public function assertNotFound(): self
    {
        return $this->assertStatus(404);
    }

    /** @param  array<string, mixed>  $subset */
    public function assertJson(array $subset): self
    {
        foreach ($subset as $key => $value) {
            Assert::assertSame($value, $this->body[$key] ?? null, (string) json_encode($this->body));
        }

        return $this;
    }

    public function assertJsonPath(string $path, mixed $value): self
    {
        Assert::assertSame($value, $this->json($path));

        return $this;
    }

    public function assertJsonCount(int $count, string $path): self
    {
        Assert::assertCount($count, (array) $this->json($path));

        return $this;
    }
}
