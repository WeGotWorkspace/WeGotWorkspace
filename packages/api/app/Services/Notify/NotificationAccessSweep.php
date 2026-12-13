<?php

declare(strict_types=1);

namespace App\Services\Notify;

use App\Models\Notification;
use App\Models\NotificationDelivery;
use App\Services\Drive\DriveShareAuthorizer;

/**
 * When access to a shared path is taken away, the notifications about files there leave the
 * bell of everyone who can no longer read them (Epic #2840): a title and a comment excerpt of a
 * file you lost are not yours to keep. Colleagues and people from outside alike.
 */
final class NotificationAccessSweep
{
    /** Domains whose rows are about a file, with its path in `data.path`. */
    private const FILE_DOMAINS = ['docs', 'sheets'];

    public function __construct(
        private readonly DriveShareAuthorizer $authorizer,
        private readonly NotificationInboxMarkers $markers,
    ) {}

    /**
     * Deletes the rows about $virtualPath, or a file below it, whose reader may no longer view
     * that file. Returns how many went.
     */
    public function afterAccessLoss(string $virtualPath): int
    {
        $root = '/'.trim($virtualPath, '/');
        if ($root === '/') {
            return 0;
        }
        // LIKE is a coarse filter (_ and % are wildcards); the prefix check below decides.
        $rows = Notification::query()
            ->whereIn('domain', self::FILE_DOMAINS)
            ->where(function ($query) use ($root): void {
                $query->where('data->path', $root)
                    ->orWhere('data->path', 'like', $root.'/%');
            })
            ->get(['id', 'principal', 'data']);

        $gone = [];
        $principals = [];
        foreach ($rows as $row) {
            $path = is_array($row->data) ? ($row->data['path'] ?? null) : null;
            if (! is_string($path) || ($path !== $root && ! str_starts_with($path, $root.'/'))) {
                continue;
            }
            $reader = ['username' => strtolower((string) $row->principal), 'role' => 'user'];
            if (! $this->authorizer->mayView($path, $reader)) {
                $gone[] = (string) $row->id;
                $principals[strtolower((string) $row->principal)] = true;
            }
        }
        if ($gone === []) {
            return 0;
        }
        NotificationDelivery::query()->whereIn('notification_id', $gone)->delete();

        $deleted = Notification::query()->whereIn('id', $gone)->delete();
        // A mass delete skips the model event that moves the marker; an open bell refetches on it.
        foreach (array_keys($principals) as $principal) {
            $this->markers->bump((string) $principal);
        }

        return $deleted;
    }
}
