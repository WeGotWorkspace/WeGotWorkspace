<?php

declare(strict_types=1);

namespace App\Dav\Server;

use App\Models\CalendarInstance;
use App\Services\Calendars\CalendarInviteShowAs;
use Sabre\CalDAV\ICalendarObject;
use Sabre\DAV\ICollection;
use Sabre\DAV\INode;
use Sabre\DAV\Server;
use Sabre\DAV\ServerPlugin;

/**
 * Accepting an invite over CalDAV sets your own copy to "Show as: Busy"
 * (#1907, {@see CalendarInviteShowAs::stampAccepted()}). On a PUT that replaces
 * an event in the signed-in user's own personal calendar, a VEVENT whose
 * PARTSTAT for that user turned ACCEPTED gets TRANSP:OPAQUE. The body is then
 * marked modified, so Sabre sends no ETag and the client reads the stored copy
 * back. Team calendars and calendars shared to the user are never touched.
 */
final class CalendarInviteAcceptPlugin extends ServerPlugin
{
    /** After the CalDAV plugin has validated the body (priority 100). */
    private const PRIORITY = 160;

    private ?Server $server = null;

    public function __construct(
        private readonly CalendarInviteShowAs $showAs,
    ) {}

    public function initialize(Server $server): void
    {
        $this->server = $server;
        $server->on('beforeWriteContent', [$this, 'beforeWriteContent'], self::PRIORITY);
        $server->on('beforeCreateFile', [$this, 'beforeCreateFile'], self::PRIORITY);
    }

    public function getPluginName(): string
    {
        return 'wgw-calendar-invite-accept';
    }

    /**
     * @param  string|resource|null  $data
     */
    public function beforeWriteContent(string $path, INode $node, mixed &$data, bool &$modified): void
    {
        if (! $node instanceof ICalendarObject) {
            return;
        }
        $stored = $node->get();
        $this->stamp($path, is_resource($stored) ? (string) stream_get_contents($stored) : (string) $stored, $data, $modified);
    }

    /**
     * A PUT that creates the object: there is no stored copy, so an accepted
     * PARTSTAT counts as turned ACCEPTED.
     *
     * @param  string|resource|null  $data
     */
    public function beforeCreateFile(string $path, mixed &$data, ICollection $parent, bool &$modified): bool
    {
        $this->stamp($path, null, $data, $modified);

        return true;
    }

    /**
     * @param  string|resource|null  $data
     */
    private function stamp(string $path, ?string $stored, mixed &$data, bool &$modified): void
    {
        $username = DavCurrentUsername::of($this->server);
        if ($username === null || ! $this->isOwnPersonalCalendarPath($username, $path)) {
            return;
        }
        if (is_resource($data)) {
            $data = (string) stream_get_contents($data);
        }
        $stamped = $this->showAs->stampAccepted($username, $stored, (string) $data);
        if ($stamped !== null) {
            $data = $stamped;
            $modified = true;
        }
    }

    /** `calendars/{user}/{calendar}/{object}` in the user's own personal calendar. */
    private function isOwnPersonalCalendarPath(string $username, string $path): bool
    {
        $parts = explode('/', trim($path, '/'));
        if (count($parts) !== 4 || $parts[0] !== 'calendars' || $parts[1] !== $username) {
            return false;
        }
        $instance = CalendarInstance::query()
            ->where('principaluri', 'principals/'.$username)
            ->where('uri', $parts[2])
            ->first();

        return $instance !== null && CalendarInviteShowAs::isOwnPersonalCalendar($username, $instance);
    }
}
