<?php

declare(strict_types=1);

namespace App\Services\AppleArchive;

final class MappedItem
{
    public const CONTACT = 'contact';

    public const GROUP = 'group';

    public function __construct(
        public readonly string $kind,
        public readonly string $uid,
        public readonly string $text,
    ) {}
}
