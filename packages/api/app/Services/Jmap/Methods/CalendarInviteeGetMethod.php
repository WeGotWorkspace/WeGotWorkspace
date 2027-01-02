<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Calendars\CalendarSchedulingNotificationService;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ServesComputedList;
use App\Services\Jmap\Snapshots\JmapSnapshotChanges;

/**
 * CalendarInvitee/get (#3228): the people the user may find and invite, as the
 * REST `calendars/scheduling/invitees` listed them: colleagues, or everyone for
 * an admin. The id is the username. `canSubmitEmail` says whether the server
 * can mail an invitation to an outside address. A directory, not synced data:
 * there is no /changes and no push type; clients compare `state`, like
 * TeamMember/get.
 */
final class CalendarInviteeGetMethod implements JmapMethodInterface
{
    use ServesComputedList;

    public function __construct(private readonly CalendarSchedulingNotificationService $notifications) {}

    public static function name(): string
    {
        return 'CalendarInvitee/get';
    }

    public static function capability(): string
    {
        return JmapCapabilities::CALENDAR_SETTINGS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $directory = $this->notifications->invitees($username);
        $list = array_map(static fn (array $person): array => ['id' => $person['username']] + $person, $directory['list']);
        $state = JmapSnapshotChanges::stateOf('d', json_encode($directory, JSON_THROW_ON_ERROR));

        return $this->computedGet($username, $args, ['state' => $state, 'list' => $list])
            + ['canSubmitEmail' => $directory['canSubmitEmail']];
    }
}
