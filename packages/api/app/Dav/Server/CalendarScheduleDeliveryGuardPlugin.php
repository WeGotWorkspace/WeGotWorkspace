<?php

declare(strict_types=1);

namespace App\Dav\Server;

use App\Models\CalendarInstance;
use App\Services\Calendars\CalendarDavImipDelivery;
use App\Services\Calendars\CalendarSchedulingDeliveryPolicy;
use App\Services\Calendars\CalendarSchedulingObjects;
use App\Services\Calendars\CalendarSchedulingReach;
use Sabre\CalDAV\Schedule\Plugin;
use Sabre\DAV\Server;
use Sabre\DAV\ServerPlugin;
use Sabre\DAVACL\Plugin as AclPlugin;
use Sabre\VObject\ITip\Message;

/**
 * CalDAV local delivery guard. Sabre's Schedule plugin updates whatever object
 * the recipient owns with the message UID (`CalDAV\Backend\PDO::getCalendarObjectByUID()`
 * only matches instances with access 1, so calendars shared to the recipient
 * are never updated and a new copy goes to an owned default calendar). The
 * guard inspects that same owned set (and instances without an access value).
 * It runs first and stops delivery to a recipient whose existing object is not
 * the matching scheduling object (see {@see CalendarSchedulingDeliveryPolicy});
 * that object stays as it is, the message gets schedule status 3.8 (no
 * authority, RFC 5546) and the skip is logged.
 *
 * It also stops local delivery to someone outside the sender's Teams
 * ({@see CalendarSchedulingReach}, #1923) and treats them like an external
 * address: the message goes out by email ({@see CalendarDavImipDelivery},
 * #1929, schedule status 1.1), and when no mail goes out the status is the one
 * Sabre's local delivery sets when it cannot find a principal. Principal
 * lookup goes through the unfiltered principal backend, so this runs before
 * Sabre reaches the recipient through the node tree.
 */
final class CalendarScheduleDeliveryGuardPlugin extends ServerPlugin
{
    /** Sabre registers scheduleLocalDelivery at the default priority 100. */
    private const PRIORITY = 90;

    /** What {@see Plugin::scheduleLocalDelivery} sets for an external address. */
    public const EXTERNAL_ADDRESS_STATUS = '3.7;Could not find principal.';

    private ?Server $server = null;

    public function __construct(
        private readonly CalendarSchedulingObjects $objects,
        private readonly CalendarSchedulingDeliveryPolicy $policy,
        private readonly CalendarSchedulingReach $reach,
        private readonly CalendarDavImipDelivery $imip,
        private readonly CalDavDeliveryRecipients $deliveryRecipients,
    ) {}

    public function initialize(Server $server): void
    {
        $this->server = $server;
        $server->on('schedule', [$this, 'beforeLocalDelivery'], self::PRIORITY);
    }

    public function getPluginName(): string
    {
        return 'wgw-schedule-delivery-guard';
    }

    public function beforeLocalDelivery(Message $message): ?bool
    {
        $acl = $this->server?->getPlugin('acl');
        if (! $acl instanceof AclPlugin) {
            return null;
        }
        $principalUri = $acl->getPrincipalByUri((string) $message->recipient);
        if (! is_string($principalUri) || $principalUri === '') {
            return null;
        }
        $sender = DavCurrentUsername::of($this->server);
        if ($sender !== null && ! $this->reachesLocally($sender, $message, $principalUri)) {
            $message->scheduleStatus = self::EXTERNAL_ADDRESS_STATUS;
            $this->imip->deliver($sender, $message);

            return false;
        }
        // Sabre's local delivery reaches the inbox through principals/{user}, which
        // resolves colleagues only (#1922). A reply to an admin's invite is let
        // through above, so open that one principal for this request.
        $this->deliveryRecipients->allow($principalUri);

        foreach ($this->objects->ownedByPrincipal($principalUri, (string) $message->uid) as $candidate) {
            if (! $this->policy->allows($message, $principalUri, $this->objects->parse($candidate['object']))) {
                $message->scheduleStatus = '3.8;No authority to change the existing object with this UID.';
                $this->policy->logSkipped($message, $principalUri);

                return false;
            }
        }

        return null;
    }

    private function reachesLocally(string $sender, Message $message, string $recipientUri): bool
    {
        if (! str_starts_with($recipientUri, 'principals/')) {
            return true;
        }

        $recipient = substr($recipientUri, strlen('principals/'));
        $method = (string) $message->method;

        return $this->reach->deliversLocally(
            $sender,
            $recipient,
            $method,
            $this->reach->calendarFor($recipient, $method, (string) $message->uid, $this->calendarIdOfRequest()),
        );
    }

    /**
     * The calendar a calendar object write targets, else none. The path is canonical
     * (`calendars/{user}/{calendar}/{object}` or `calendars/groups/{slug}/{calendar}/{object}`),
     * so a Team member's `team~` path resolves to the Team's calendar.
     */
    private function calendarIdOfRequest(): ?int
    {
        $path = TeamCollectionName::canonicalPath(trim((string) $this->server?->getRequestUri(), '/'));
        if (! str_starts_with($path, 'calendars/')) {
            return null;
        }
        $segments = explode('/', substr($path, strlen('calendars/')));
        if (count($segments) < 3 || in_array('inbox', $segments, true) || in_array('', $segments, true)) {
            return null;
        }
        array_pop($segments);
        $calendarUri = array_pop($segments);
        $id = CalendarInstance::query()
            ->where('principaluri', 'principals/'.rawurldecode(implode('/', $segments)))
            ->where('uri', rawurldecode($calendarUri))
            ->value('calendarid');

        return $id === null ? null : (int) $id;
    }
}
