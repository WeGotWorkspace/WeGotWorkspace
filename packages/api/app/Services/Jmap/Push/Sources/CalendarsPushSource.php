<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Calendars\CalendarRepository;
use App\Services\Calendars\CollectionKind;
use App\Services\Jmap\JmapAccountStateCodec;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;

final class CalendarsPushSource extends AbstractPushSource
{
    public function __construct(private readonly CalendarRepository $calendars) {}

    public function name(): string
    {
        return 'calendars';
    }

    public function types(): array
    {
        return ['CalendarEvent', 'Calendar'];
    }

    public function capability(): string
    {
        return JmapCapabilities::CALENDARS;
    }

    public function calDavKind(): CollectionKind
    {
        return CollectionKind::EventCalendar;
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same(JmapAccountStateCodec::compose(
            $this->calendars->syncTokensFor($context->instances(CollectionKind::EventCalendar)),
        ));
    }

    public function stateSource(): string
    {
        return 'calendar instances + synctokens';
    }

    public function note(): string
    {
        return 'existing';
    }
}
