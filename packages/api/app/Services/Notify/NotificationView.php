<?php

declare(strict_types=1);

namespace App\Services\Notify;

/**
 * A notification row as its reader sees it: the facts the client words it
 * from (null when the source is gone), and the title and body the server
 * words from the same facts.
 */
final readonly class NotificationView
{
    /**
     * @param  array<string, mixed>|null  $data
     */
    public function __construct(
        public ?array $data,
        public string $title,
        public ?string $body,
    ) {}
}
