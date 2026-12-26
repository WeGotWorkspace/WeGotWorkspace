<?php

declare(strict_types=1);

namespace App\Services\Notes;

/**
 * #3140: the API says `archived: true|false`. Storage keeps the VJOURNAL
 * STATUS (CANCELLED archives, FINAL restores). The old `status` field and
 * `?status=active|CANCELLED` filter still work for one release (#3146);
 * `archived` wins when both are sent.
 */
final class NoteArchivedField
{
    /**
     * Turns `archived` in a create or patch into the stored status.
     *
     * @param  array<string, mixed>  $payload
     * @param  string|null  $notArchived  the status for `archived: false`: none on create, FINAL on a patch (restore)
     * @return array<string, mixed>
     */
    public static function toStatus(array $payload, ?string $notArchived): array
    {
        if (! array_key_exists('archived', $payload)) {
            return $payload;
        }
        // The values Laravel's `boolean` rule lets through; anything else (null too) changes nothing.
        $archived = match ($payload['archived']) {
            true, 1, '1' => true,
            false, 0, '0' => false,
            default => null,
        };
        unset($payload['archived']);
        if ($archived !== null) {
            $payload['status'] = $archived ? 'CANCELLED' : $notArchived;
        }

        return $payload;
    }

    /** The repository's list filter: CANCELLED for the archive, `active` for the rest. */
    public static function listFilter(?bool $archived, ?string $status): ?string
    {
        if ($archived === null) {
            return $status;
        }

        return $archived ? 'CANCELLED' : 'active';
    }
}
