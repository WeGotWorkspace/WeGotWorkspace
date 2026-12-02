<?php

declare(strict_types=1);

namespace App\Services\Versions;

use App\Models\FileVersion;
use App\Models\Principal;

/**
 * The `FileVersion` wire shape (openapi/schemas/versions/file-versions.json).
 * `savedBy` and `editedBy` carry display names: a principal without one
 * shows its username, and a share-link guest shows "Guest" (its subject
 * names a session key, which is not for other people's eyes).
 */
final class VersionPresenter
{
    public const GUEST_NAME = 'Guest';

    /**
     * @param  list<FileVersion>  $versions
     * @return list<array<string, mixed>>
     */
    public function many(array $versions): array
    {
        $names = $this->displayNames($versions);

        return array_map(fn (FileVersion $v): array => $this->shape($v, $names), $versions);
    }

    /** @return array<string, mixed> */
    public function one(FileVersion $version): array
    {
        return $this->many([$version])[0];
    }

    /**
     * @param  array<string, string>  $names
     * @return array<string, mixed>
     */
    private function shape(FileVersion $v, array $names): array
    {
        $parents = array_values(array_filter([$v->parent_version_id, $v->merge_parent_version_id], static fn (?string $id): bool => $id !== null && $id !== ''));
        $effective = $v->isOpen() ? ($v->last_write_at ?? $v->opened_at) : ($v->effective_time ?? $v->sealed_at);

        return [
            'versionId' => (string) $v->version_id,
            'parentVersionIds' => $parents,
            'effectiveTime' => $effective?->toIso8601ZuluString(),
            'sealedAt' => $v->isOpen() ? null : $v->sealed_at?->toIso8601ZuluString(),
            'clientTime' => $v->client_time?->toIso8601ZuluString(),
            'savedBy' => self::named($v->saved_by, $names),
            'editedBy' => self::named($v->edited_by, $names),
            'name' => $v->name,
            'label' => $v->label,
            'restoredFrom' => $v->label === FileVersion::LABEL_RESTORED_FROM ? $v->restored_from_version_id : null,
            'sizeBytes' => (int) $v->size_bytes,
            'gapAfter' => (bool) $v->gap_after,
        ];
    }

    /**
     * @param  list<string>|null  $ids
     * @param  array<string, string>  $names
     * @return list<string>
     */
    private static function named(?array $ids, array $names): array
    {
        $out = [];
        $guest = false;
        foreach (array_unique($ids ?? []) as $id) {
            if (str_starts_with($id, 'share:')) {
                // Guest sessions all read "Guest": list it once.
                if (! $guest) {
                    $out[] = self::GUEST_NAME;
                }
                $guest = true;

                continue;
            }
            $out[] = $names[$id] ?? $id;
        }

        return $out;
    }

    /**
     * @param  list<FileVersion>  $versions
     * @return array<string, string> principal id → display name
     */
    private function displayNames(array $versions): array
    {
        $ids = [];
        foreach ($versions as $v) {
            foreach ([...($v->saved_by ?? []), ...($v->edited_by ?? [])] as $id) {
                if ($id !== '' && ! str_starts_with($id, 'share:')) {
                    $ids['principals/'.$id] = true;
                }
            }
        }
        if ($ids === []) {
            return [];
        }
        $names = [];
        foreach (Principal::query()->whereIn('uri', array_keys($ids))->get(['uri', 'displayname']) as $row) {
            $id = substr((string) $row->uri, strlen('principals/'));
            $display = trim((string) $row->displayname);
            $names[$id] = $display !== '' ? $display : $id;
        }

        return $names;
    }
}
