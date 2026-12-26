<?php

declare(strict_types=1);

namespace App\Services\Notify;

/**
 * The line a notification shows without its source (#3034): shown when the
 * source is gone or the reader may not see it, and the title a row of a kind
 * that stores references keeps. It names the kind and nothing from the
 * source.
 */
final class NotificationNeutralTitle
{
    public static function for(string $domain, string $action): string
    {
        return match ($domain.'.'.$action) {
            'docs.shared' => 'A document was shared with you',
            'docs.thread_activity' => 'New activity on a document',
            'docs.mentioned' => 'You were mentioned in a document',
            'sheets.mentioned' => 'You were mentioned in a spreadsheet',
            'tasks.mentioned' => 'You were mentioned on a task',
            'calendar.alert_due' => 'Calendar reminder',
            'calendar.invite' => 'Calendar invitation',
            'calendar.rsvp' => 'Calendar RSVP update',
            'calendar.shared' => 'A calendar was shared with you',
            'notes.shared' => 'A notebook was shared with you',
            'tasks.alert_due' => 'Task reminder',
            'tasks.list_shared' => 'A task list was shared with you',
            'tasks.status_changed' => 'Task status changed',
            'tasks.assigned' => 'You were assigned a task',
            'chat.message_posted' => 'New chat message',
            'chat.mentioned' => 'You were mentioned in chat',
            'meet.started' => 'A meeting started',
            default => 'Notification',
        };
    }
}
