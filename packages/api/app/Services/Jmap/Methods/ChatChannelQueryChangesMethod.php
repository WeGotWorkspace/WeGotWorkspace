<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;

/**
 * ChatChannel/queryChanges pairs with ChatChannel/query (canCalculateChanges: false);
 * cannotCalculateChanges is the RFC-sanctioned answer. A client follows channel
 * changes with ChatChannel/changes.
 */
final class ChatChannelQueryChangesMethod implements JmapMethodInterface
{
    public static function name(): string
    {
        return 'ChatChannel/queryChanges';
    }

    public static function capability(): string
    {
        return JmapCapabilities::CHAT;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        throw new JmapMethodException('cannotCalculateChanges', 'ChatChannel/queryChanges is not supported.');
    }
}
