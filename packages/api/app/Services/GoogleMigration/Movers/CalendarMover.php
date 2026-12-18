<?php

declare(strict_types=1);

namespace App\Services\GoogleMigration\Movers;

use App\Services\GoogleMigration\Google\GoogleWorkspaceReader;
use App\Services\GoogleMigration\Wgw\WgwCollectionWriter;

/**
 * Owned calendars, raw ICS from Google CalDAV (#2930). The primary calendar lands in the
 * person's default calendar; others get a calendar of their own. Shared-in calendars move
 * with their owner.
 */
final class CalendarMover implements GoogleMover
{
    public function __construct(private readonly GoogleWorkspaceReader $google, private readonly WgwCollectionWriter $wgw) {}

    public function step(MoveStep $step): bool
    {
        $job = $step->job;
        $subject = $job->google_email;
        if (! isset($step->cursor['calendars'])) {
            $calendars = [];
            foreach ($this->google->calendars($subject) as $cal) {
                $id = (string) $cal['id'];
                if (($cal['accessRole'] ?? '') !== 'owner') {
                    $step->count('calendars_skipped_not_owner');

                    continue;
                }
                $name = (string) ($cal['summaryOverride'] ?? $cal['summary'] ?? $id);
                $target = ($cal['primary'] ?? false) === true
                    ? 'default'
                    : $this->wgw->ensureCalendar($job->username, Slug::collectionId('google', $name, $id), $name, $cal['backgroundColor'] ?? null);
                $calendars[] = ['gid' => $id, 'target' => $target, 'name' => $name];
                $step->count('calendars');
            }
            $step->cursor = ['calendars' => $calendars, 'ci' => 0, 'oi' => 0, 'fetched' => false];
        }

        $calendars = $step->cursor['calendars'];
        while ($step->cursor['ci'] < count($calendars)) {
            $cal = $calendars[$step->cursor['ci']];
            $file = 'calendar-'.$step->cursor['ci'].'.json';
            if (! $step->cursor['fetched']) {
                $step->putJson($file, $this->google->calendarObjects($subject, $cal['gid']));
                foreach ($this->google->calendarExtras($subject, $cal['gid']) as $kind => $n) {
                    $step->loss("{$n} events in \"{$cal['name']}\"", $kind === 'colorId'
                        ? 'Event colours are not in the calendar file and are not moved.'
                        : 'Google '.substr($kind, strlen('eventType:')).' events come over as ordinary events.');
                }
                $step->cursor['fetched'] = true;
                $step->cursor['oi'] = 0;
            }
            $objects = $step->getJson($file);
            while ($step->cursor['oi'] < count($objects)) {
                if (! $step->timeLeft()) {
                    return false;
                }
                $ics = (string) $objects[$step->cursor['oi']];
                $step->cursor['oi']++;
                $uid = Slug::icsUid($ics);
                if ($uid === null) {
                    $step->loss("event in \"{$cal['name']}\"", 'No UID in the calendar file.');

                    continue;
                }
                try {
                    $step->count('events_'.$this->wgw->upsertEvent($job->username, $cal['target'], $uid, $ics));
                } catch (\Throwable $e) {
                    $step->count('events_failed');
                    $step->loss('event '.self::summary($ics)." in \"{$cal['name']}\"", $e->getMessage());
                }
            }
            @unlink($step->scratch($file));
            $step->cursor['ci']++;
            $step->cursor['fetched'] = false;
        }

        return true;
    }

    private static function summary(string $ics): string
    {
        return preg_match('/^SUMMARY:(.*?)\r?$/m', $ics, $m) === 1 ? '"'.mb_substr(stripcslashes($m[1]), 0, 80).'"' : '(no title)';
    }
}
