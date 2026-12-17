<?php

declare(strict_types=1);

namespace App\Services\Calendars;

use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\ITip\Broker;
use Sabre\VObject\ITip\Message;

/**
 * iTIP broker for delivery to a local invitee: an organizer REQUEST replaces
 * the copy as Sabre does, but a copy the invitee accepted keeps its own
 * "Show as" ({@see CalendarInviteShowAs::keepAcceptedShowAs()}). Used by REST
 * delivery and by the CalDAV schedule plugin.
 */
final class InviteCopyBroker extends Broker
{
    public function __construct(
        private readonly CalendarInviteShowAs $showAs,
    ) {}

    protected function processMessageRequest(Message $itipMessage, ?VCalendar $existingObject = null)
    {
        $before = $existingObject !== null ? clone $existingObject : null;
        $result = parent::processMessageRequest($itipMessage, $existingObject);
        if ($result instanceof VCalendar) {
            $this->showAs->keepAcceptedShowAs($result, $before, [(string) $itipMessage->recipient]);
        }

        return $result;
    }
}
