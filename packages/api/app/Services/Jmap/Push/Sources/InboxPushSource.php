<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;
use App\Services\Notify\NotificationInboxMarkers;

final class InboxPushSource extends AbstractPushSource
{
    public function __construct(private readonly NotificationInboxMarkers $inbox) {}

    public function name(): string
    {
        return 'inbox';
    }

    public function capability(): string
    {
        return JmapCapabilities::NOTIFICATIONS;
    }

    public function types(): array
    {
        return ['Notification'];
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same((string) $this->inbox->markerFor($context->username));
    }

    public function stateSource(): string
    {
        return 'a change marker per principal on `notifications` (below)';
    }

    public function note(): string
    {
        return 'the JMAP `Notification` state (urn:wgw:jmap:notifications); the client reads the inbox with Notification/query + get';
    }
}
