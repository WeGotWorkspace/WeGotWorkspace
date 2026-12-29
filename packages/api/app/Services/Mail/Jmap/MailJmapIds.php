<?php

declare(strict_types=1);

namespace App\Services\Mail\Jmap;

/** Opaque JMAP ids of the mail index: `b<n>` Mailbox, `e<n>` Email, `t<n>` Thread. */
final class MailJmapIds
{
    public const MAILBOX = 'b';

    public const EMAIL = 'e';

    public const THREAD = 't';

    public static function id(string $prefix, int $rowId): string
    {
        return $prefix.$rowId;
    }

    public static function row(string $prefix, mixed $id): ?int
    {
        if (! is_string($id) || preg_match('/^'.$prefix.'([1-9]\d{0,17})$/', $id, $m) !== 1) {
            return null;
        }

        return (int) $m[1];
    }
}
