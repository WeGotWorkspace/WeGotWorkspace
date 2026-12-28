<?php

declare(strict_types=1);

namespace App\Services\Collab\Log;

use App\Models\JmapFileNode;

/**
 * Collab log document ids (#2446). Docs and Sheets use the FileNode id, so
 * a rename or trash keeps the log. Text fields follow their state rows: a
 * Note has one per calendar object, a Task one per (object, VTODO uid),
 * because a native client may put a second VTODO in the same file.
 */
final class CollabLogIds
{
    public static function note(int $calendarObjectId): string
    {
        return 'tf-notes-'.$calendarObjectId;
    }

    public static function task(int $calendarObjectId, string $vtodoUid): string
    {
        return 'tf-tasks-'.$calendarObjectId.'-'.substr(hash('sha256', $vtodoUid), 0, 32);
    }

    /** The live file node at a document storage key, or null when the index has none. */
    public static function fileNodeAt(string $documentKey): ?string
    {
        $id = JmapFileNode::query()
            ->where('storage_key', $documentKey)
            ->whereNull('deleted_at')
            ->where('is_dir', false)
            ->value('node_id');

        return is_string($id) ? $id : null;
    }
}
