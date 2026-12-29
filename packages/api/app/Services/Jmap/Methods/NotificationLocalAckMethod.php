<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Notify\NotificationInboxService;

/**
 * Notification/localAck: a visible window (or a Meet call) showed these rows,
 * so the VAPID sweep skips their push on every device (docs/architecture/notifications.md).
 *
 * Not a Notification/set: whether a window showed a row is push bookkeeping
 * on the row's delivery, not part of the Notification object. No client
 * reads it and it changes no state, so it wakes no other tab. Ids that are
 * not the caller's rows are skipped, so the answer says nothing about them.
 */
final class NotificationLocalAckMethod implements JmapMethodInterface
{
    /** Same cap as the REST batch it replaces. */
    public const MAX_IDS = 100;

    public function __construct(private readonly NotificationInboxService $inbox) {}

    public static function name(): string
    {
        return 'Notification/localAck';
    }

    public static function capability(): string
    {
        return JmapCapabilities::NOTIFICATIONS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $ids = $args['ids'] ?? null;
        if (! is_array($ids) || ! array_is_list($ids) || $ids === []) {
            throw new JmapMethodException('invalidArguments', 'ids must be a non-empty array of ids.');
        }
        if (count($ids) > self::MAX_IDS) {
            throw new JmapMethodException('requestTooLarge', 'At most '.self::MAX_IDS.' ids.');
        }
        foreach ($ids as $id) {
            if (! is_string($id) || $id === '' || strlen($id) > 64) {
                throw new JmapMethodException('invalidArguments', 'ids must contain non-empty strings of at most 64 characters.');
            }
        }
        $this->inbox->ackLocalDeliveries($username, array_values(array_unique($ids)));

        return ['accountId' => $username];
    }
}
