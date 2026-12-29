<?php

declare(strict_types=1);

namespace App\Services\Mail\Jmap;

use App\Models\MailMailbox;

/** RFC 8621 §2 Mailbox objects from index rows. */
final class MailMailboxView
{
    /** @return array<string, mixed> */
    public static function present(MailMailbox $mailbox): array
    {
        return [
            'id' => MailJmapIds::id(MailJmapIds::MAILBOX, $mailbox->id),
            'name' => $mailbox->name,
            'parentId' => $mailbox->parent_id !== null ? MailJmapIds::id(MailJmapIds::MAILBOX, $mailbox->parent_id) : null,
            'role' => $mailbox->role,
            'sortOrder' => $mailbox->sort_order,
            'totalEmails' => $mailbox->total_emails,
            'unreadEmails' => $mailbox->unread_emails,
            // Threads are counted as messages: IMAP has no thread count per folder.
            'totalThreads' => $mailbox->total_emails,
            'unreadThreads' => $mailbox->unread_emails,
            'myRights' => [
                'mayReadItems' => true,
                'mayAddItems' => true,
                'mayRemoveItems' => true,
                'maySetSeen' => true,
                'maySetKeywords' => true,
                'mayCreateChild' => true,
                'mayRename' => $mailbox->role === null,
                'mayDelete' => $mailbox->role === null,
                'maySubmit' => true,
            ],
            'isSubscribed' => true,
        ];
    }
}
