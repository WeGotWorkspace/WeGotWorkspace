<?php

declare(strict_types=1);

namespace App\Services\Notify\Sources;

use App\Models\CalendarInstance;
use App\Services\Notify\CollectionSharedNotify;
use App\Services\Notify\NotificationSource;
use App\Services\Threads\ThreadAuthorNames;
use Sabre\DAV\Sharing\Plugin as SharingPlugin;

/**
 * Calendar, notebook and task-list shares from the share itself (#3034,
 * chunk B4). A row keeps the sharer's username, today's collection id under
 * today's key, the internal calendar id and the access; the collection's
 * name is the reader's own copy's name, read when the row is shown. That
 * copy exists only while the share does: without it, nothing.
 */
final class CollectionSharedNotificationSource implements NotificationSource
{
    /** What a share row keeps: ids, the username, the access, the scope. */
    private const REFERENCES = [
        'access',
        'actorUsername',
        'calendarId',
        'collectionId',
        'groupSlug',
        'internalCalendarId',
        'notebookId',
        'projectId',
        'taskListId',
    ];

    /** Copied text that rows written before chunk B4 carry. */
    private const TEXT_KEYS = ['actor', 'calendarName', 'collectionName', 'listName', 'notebookName'];

    /** The name under each kind's own key, as the formatter and the client read it. */
    private const NAME_KEYS = [
        'calendar' => 'calendarName',
        'notes' => 'notebookName',
        'tasks' => 'listName',
    ];

    public function kinds(): array
    {
        return [
            'calendar.'.CollectionSharedNotify::CALENDAR_ACTION,
            'notes.'.CollectionSharedNotify::NOTES_ACTION,
            'tasks.'.CollectionSharedNotify::TASKS_ACTION,
        ];
    }

    public function handles(array $data): bool
    {
        foreach (self::TEXT_KEYS as $key) {
            if (array_key_exists($key, $data)) {
                return false;
            }
        }

        return is_int($data['internalCalendarId'] ?? null);
    }

    public function references(array $facts): array
    {
        return array_intersect_key($facts, array_flip(self::REFERENCES));
    }

    public function resolve(string $reader, array $rows): array
    {
        $ids = [];
        foreach ($rows as $row) {
            $ids[] = (int) ((is_array($row->data) ? $row->data : [])['internalCalendarId'] ?? 0);
        }
        /** @var array<int, string> $names the reader's own copy, by calendar id */
        $names = CalendarInstance::query()
            ->where('principaluri', 'principals/'.$reader)
            ->whereIn('calendarid', array_values(array_unique($ids)))
            ->where('access', '!=', SharingPlugin::ACCESS_SHAREDOWNER)
            ->pluck('displayname', 'calendarid')
            ->map(static fn ($name): string => trim((string) $name))
            ->all();

        $actors = ThreadAuthorNames::lookup(array_values(array_unique(array_map(
            static fn ($row): string => (string) ((is_array($row->data) ? $row->data : [])['actorUsername'] ?? ''),
            $rows,
        ))));

        $out = [];
        foreach ($rows as $row) {
            $data = is_array($row->data) ? $row->data : [];
            $calendarId = (int) $data['internalCalendarId'];
            if (! array_key_exists($calendarId, $names)) {
                $out[(string) $row->id] = null;

                continue;
            }
            $actor = (string) ($data['actorUsername'] ?? '');
            $out[(string) $row->id] = [
                ...$data,
                'actor' => $actor === '' ? 'Someone' : ($actors[$actor] ?? $actor),
                'collectionName' => $names[$calendarId],
                self::NAME_KEYS[(string) $row->domain] ?? 'collectionName' => $names[$calendarId],
            ];
        }

        return $out;
    }
}
