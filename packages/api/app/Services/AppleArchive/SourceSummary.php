<?php

declare(strict_types=1);

namespace App\Services\AppleArchive;

final class SourceSummary
{
    public function __construct(
        public readonly string $id,
        public readonly string $name,
        public readonly int $items,
        public readonly int $groups = 0,
    ) {}

    /** @return array{id: string, name: string, contacts: int, groups: int} */
    public function toArray(): array
    {
        return ['id' => $this->id, 'name' => $this->name, 'contacts' => $this->items, 'groups' => $this->groups];
    }
}
