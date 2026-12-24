<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Calendars\CollectionKind;
use App\Services\Chat\ChatChannelRepository;
use App\Services\Jmap\JmapAccountStateCodec;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;

final class ChatPushSource extends AbstractPushSource
{
    public function name(): string
    {
        return 'chat';
    }

    public function types(): array
    {
        return ['ChatMessage', 'ChatChannel'];
    }

    public function capability(): string
    {
        return JmapCapabilities::CHAT;
    }

    public function calDavKind(): CollectionKind
    {
        return CollectionKind::ChatChannel;
    }

    /**
     * Channel uri => synctoken, as {@see ChatChannelRepository::channelSyncTokens()} builds it.
     */
    public function state(PushStateContext $context): PushState
    {
        $tokens = [];
        foreach ($context->instances(CollectionKind::ChatChannel) as $instance) {
            $tokens[(string) $instance->uri] = (string) (int) ($instance->calendar->synctoken ?? 1);
        }

        return PushState::same(JmapAccountStateCodec::compose($tokens));
    }

    public function stateSource(): string
    {
        return 'channel instances + synctokens';
    }

    public function note(): string
    {
        return 'existing';
    }
}
