<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push;

/**
 * What one source says for one user: the `state` the StateChange carries, and the `basis`
 * the id hash is taken over. They are the same string, except for `FileNode`, whose pushed
 * value is the `FileNode/changes` cursor while its hash covers the user's root markers.
 */
final readonly class PushState
{
    public function __construct(
        public string $state,
        public string $basis,
    ) {}

    public static function same(string $state): self
    {
        return new self($state, $state);
    }
}
