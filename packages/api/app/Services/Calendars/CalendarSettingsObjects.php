<?php

declare(strict_types=1);

namespace App\Services\Calendars;

use App\Exceptions\ApiHttpException;
use App\Services\Calendars\Availability\AvailabilitySettingsPayload;
use App\Services\Calendars\Imip\ImipMailboxPayload;
use App\Services\Calendars\WorkingHours\WorkingHoursPayload;
use App\Services\Jmap\Snapshots\JmapSnapshotChanges;

/**
 * The user's calendar settings as JMAP singletons (#3228): `WorkingHours`,
 * `AvailabilitySettings` and `CalendarReplyMailbox`, each with the one id
 * {@see self::SINGLETON}. Their properties are the REST bodies they replace.
 *
 * The three share one state, a hash over all three objects, so a change to
 * any moves it; the push type of each rings with it. A mailbox poll that only
 * moves `lastCheckedAt` does not.
 */
final class CalendarSettingsObjects
{
    public const SINGLETON = 'singleton';

    public const WORKING_HOURS = 'WorkingHours';

    public const AVAILABILITY = 'AvailabilitySettings';

    public const REPLY_MAILBOX = 'CalendarReplyMailbox';

    public const TYPES = [self::WORKING_HOURS, self::AVAILABILITY, self::REPLY_MAILBOX];

    public function __construct(
        private readonly WorkingHoursPayload $workingHours,
        private readonly AvailabilitySettingsPayload $availability,
        private readonly ImipMailboxPayload $mailbox,
    ) {}

    /**
     * The shared state. The reply mailbox's `lastCheckedAt` and `lastSuccessAt` are left out:
     * every poll moves them (a good poll moves both, every couple of minutes), and that alone
     * must not make every open settings pane read again or fail an `ifInState`.
     */
    public function state(string $username): string
    {
        $objects = array_map(fn (string $type): array => $this->object($type, $username), self::TYPES);
        if (is_array($objects[2]['mailbox'] ?? null)) {
            unset($objects[2]['mailbox']['lastCheckedAt'], $objects[2]['mailbox']['lastSuccessAt']);
        }

        return JmapSnapshotChanges::stateOf('p', json_encode($objects, JSON_THROW_ON_ERROR));
    }

    /** @return array<string, mixed> */
    public function object(string $type, string $username): array
    {
        return ['id' => self::SINGLETON] + match ($type) {
            self::WORKING_HOURS => $this->workingHours->show($username),
            self::AVAILABILITY => $this->availability->show($username),
            self::REPLY_MAILBOX => $this->mailbox->show($username),
            default => throw new \LogicException('Not a calendar setting: '.$type),
        };
    }

    /**
     * Apply a PatchObject of top-level properties, as the REST `PUT` took them.
     * `CalendarReplyMailbox` takes `mailbox`: the settings to connect with (a
     * login is tried first), or null to disconnect.
     *
     * @param  array<string, mixed>  $patch
     */
    public function update(string $type, string $username, array $patch): void
    {
        unset($patch['id']);
        if ($type !== self::REPLY_MAILBOX) {
            match ($type) {
                self::WORKING_HOURS => $this->workingHours->update($username, $patch),
                self::AVAILABILITY => $this->availability->update($username, $patch),
                default => throw new \LogicException('Not a calendar setting: '.$type),
            };

            return;
        }
        if (array_keys($patch) !== ['mailbox']) {
            throw new ApiHttpException(400, 'Only mailbox can be set.', 'invalidProperties', ['mailbox']);
        }
        if ($patch['mailbox'] === null) {
            $this->mailbox->delete($username);

            return;
        }
        $this->mailbox->update($username, $patch['mailbox']);
    }

    /**
     * Log in to the connected reply mailbox again (the REST `POST .../test`).
     *
     * @return array<string, mixed>
     */
    public function testReplyMailbox(string $username): array
    {
        return ['id' => self::SINGLETON] + $this->mailbox->test($username);
    }
}
