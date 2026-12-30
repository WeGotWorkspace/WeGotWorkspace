<?php

declare(strict_types=1);

namespace App\Services\Tasks;

use App\Models\CalendarInstance;
use App\Models\CalendarObject;
use App\Services\Admin\AdminConstants;
use App\Services\Calendars\CalendarCollectionAccess;
use App\Services\Calendars\CalendarObjectFacts;
use App\Services\Calendars\CollectionKind;
use App\Services\Drive\DriveGroupResolver;
use App\Services\Tasks\Conversion\IcsJmapTaskConverter;

/**
 * Finds a task the caller can reach: by its REST id, or by the calendar and
 * VTODO UID a live-text room key names (#2208).
 */
final class TaskLocator
{
    /** Files holding a room's UID as a second component that are parsed on one join, poll or send. */
    private const MAX_TEXT_CANDIDATES = 20;

    public function __construct(
        private readonly TaskListRepository $taskLists,
        private readonly DriveGroupResolver $groups,
        private readonly CalendarCollectionAccess $collectionAccess,
        private readonly TaskMapper $mapper,
        private readonly CalendarObjectFacts $facts,
    ) {}

    /**
     * The task a live-text room key names (#2208): `task:`, a decimal
     * calendar id, `:`, then the whole remainder as the VTODO UID. Null for
     * a malformed key, an unknown task, or a list the caller cannot reach
     * (hidden and dismissed shares included).
     *
     * @return array{object: CalendarObject, instance: CalendarInstance}|null
     */
    public function findForRoom(string $username, string $room): ?array
    {
        if (preg_match('/\Atask:([0-9]+):(.+)\z/s', $room, $matches) !== 1) {
            return null;
        }
        $calendarId = (int) $matches[1];
        $uid = $matches[2];

        $instance = $this->instanceFor(
            $username,
            $calendarId,
            CalendarInstance::query()
                ->where('calendarid', $calendarId)
                ->where(fn ($reachable) => $this->collectionAccess->whereReachable($reachable, $username, $this->accessiblePrincipalUris($username)))
                ->pluck('id')
                ->all(),
        );
        if ($instance === null) {
            return null;
        }

        // The object's own `uid` first. A second VTODO in a file is not the
        // object's `uid`; the facts index holds every component's UID, so a
        // capped lookup finds it (#3036). The component check below decides
        // either way.
        $byUid = CalendarObject::query()
            ->where('calendarid', $calendarId)
            ->where('uid', $uid)
            ->orderBy('id')
            ->get();
        $match = $this->firstWithComponent($byUid, $uid);
        if ($match !== null) {
            return ['object' => $match, 'instance' => $instance];
        }
        $this->facts->refresh($calendarId);
        $byText = CalendarObject::query()
            ->where('calendarid', $calendarId)
            ->where('uid', '!=', $uid)
            ->whereIn('id', $this->facts->objectIds(CalendarObjectFacts::UID, $uid))
            ->orderBy('id')
            ->limit(self::MAX_TEXT_CANDIDATES)
            ->get();
        $match = $this->firstWithComponent($byText, $uid);
        if ($match !== null) {
            return ['object' => $match, 'instance' => $instance];
        }

        return null;
    }

    /**
     * @return array{
     *     object: CalendarObject,
     *     instance: CalendarInstance,
     *     taskListUri: string,
     *     vtodoUid: string|null
     * }|null
     */
    public function find(string $username, string $taskId): ?array
    {
        $parsed = IcsJmapTaskConverter::parseTaskId($taskId);
        $objectUri = $parsed['objectUri'];
        $vtodoUid = $parsed['vtodoUid'];

        $rows = CalendarObject::query()
            ->from('calendarobjects as o')
            ->join('calendars as c', 'c.id', '=', 'o.calendarid')
            ->join('calendarinstances as i', 'i.calendarid', '=', 'c.id')
            ->where('o.uri', $objectUri)
            ->where(fn ($reachable) => $this->collectionAccess->whereReachable($reachable, $username, $this->accessiblePrincipalUris($username), 'i.principaluri', 'i.calendarid'))
            ->where('c.components', 'like', '%VTODO%')
            ->select([
                'o.id',
                'i.id as instance_id',
            ])
            ->get();

        if ($rows->isEmpty()) {
            return null;
        }

        $objectId = (int) $rows->first()->id;
        $object = CalendarObject::query()->find($objectId);
        if ($object === null) {
            return null;
        }

        $instance = $this->instanceFor(
            $username,
            (int) $object->calendarid,
            $rows->where('id', $objectId)->pluck('instance_id')->all(),
        );
        if ($instance === null) {
            return null;
        }

        return [
            'object' => $object,
            'instance' => $instance,
            'taskListUri' => $this->taskLists->apiIdForInstance($instance),
            'vtodoUid' => $vtodoUid,
        ];
    }

    /**
     * {@see find()} for many REST ids at once, for notification rows (#3034)
     * and Task/get (#3304): one query for the reachable objects, one for the
     * reader's task lists, one for the instances of lists the overview does
     * not show, one for the objects. A task the caller cannot reach (or a
     * dismissed or hidden share) is left out, as find() returns null for it.
     * Each task comes with the instance find() reaches it through.
     *
     * @param  list<string>  $taskIds
     * @return array<string, array{object: CalendarObject, instance: CalendarInstance, vtodoUid: string|null}> by task id
     */
    public function findMany(string $username, array $taskIds): array
    {
        $byUri = [];
        foreach (array_unique($taskIds) as $taskId) {
            $parsed = IcsJmapTaskConverter::parseTaskId($taskId);
            $byUri[$parsed['objectUri']][$taskId] = $parsed['vtodoUid'];
        }
        if ($byUri === []) {
            return [];
        }
        $rows = CalendarObject::query()
            ->from('calendarobjects as o')
            ->join('calendars as c', 'c.id', '=', 'o.calendarid')
            ->join('calendarinstances as i', 'i.calendarid', '=', 'c.id')
            ->whereIn('o.uri', array_map('strval', array_keys($byUri)))
            ->where(fn ($reachable) => $this->collectionAccess->whereReachable($reachable, $username, $this->accessiblePrincipalUris($username), 'i.principaluri', 'i.calendarid'))
            ->where('c.components', 'like', '%VTODO%')
            ->orderBy('o.id')
            ->select(['o.id', 'o.uri', 'o.calendarid', 'i.id as instance_id'])
            ->get();
        if ($rows->isEmpty()) {
            return [];
        }

        /** @var array<int, CalendarInstance> $listed the instance the overview shows, per calendar */
        $listed = [];
        foreach ($this->collectionAccess->accessibleInstances($username, CollectionKind::TaskList) as $instance) {
            $listed[(int) $instance->calendarid] ??= $instance;
        }
        /** @var array<string, array{object: int, calendar: int}> $firstByUri the first reachable object per uri, as find() takes */
        $firstByUri = [];
        /** @var list<int> $candidateIds instances of the lists the overview does not show */
        $candidateIds = [];
        foreach ($rows->groupBy('uri') as $uri => $matches) {
            $first = $matches->first();
            if ($first === null) {
                continue;
            }
            $objectId = (int) $first->id;
            $calendarId = (int) $first->calendarid;
            $firstByUri[(string) $uri] = ['object' => $objectId, 'calendar' => $calendarId];
            if (! isset($listed[$calendarId])) {
                foreach ($matches->where('id', $objectId)->pluck('instance_id') as $instanceId) {
                    $candidateIds[] = (int) $instanceId;
                }
            }
        }
        // As instanceFor() does for one list, for all unlisted lists at once:
        // one query, then the visibility rules, so the cost does not grow per row.
        // The first visible instance per calendar is the one instanceFor() picks.
        /** @var array<int, CalendarInstance> $reachedUnlisted */
        $reachedUnlisted = [];
        if ($candidateIds !== []) {
            $visible = $this->collectionAccess->visibleHighestAccess(
                $username,
                CalendarInstance::query()->whereIn('id', array_values(array_unique($candidateIds)))->orderBy('id')->get(),
            );
            foreach ($visible as $instance) {
                $reachedUnlisted[(int) $instance->calendarid] ??= $instance;
            }
        }
        /** @var array<string, array{object: int, instance: CalendarInstance}> $reachedByUri */
        $reachedByUri = [];
        foreach ($firstByUri as $uri => $first) {
            $instance = $listed[$first['calendar']] ?? $reachedUnlisted[$first['calendar']] ?? null;
            if ($instance !== null) {
                $reachedByUri[$uri] = ['object' => $first['object'], 'instance' => $instance];
            }
        }
        $objects = CalendarObject::query()->whereIn('id', array_column($reachedByUri, 'object'))->get()->keyBy('id');

        $out = [];
        foreach ($reachedByUri as $uri => $reached) {
            $object = $objects->get($reached['object']);
            if (! $object instanceof CalendarObject) {
                continue;
            }
            foreach ($byUri[$uri] ?? [] as $taskId => $vtodoUid) {
                $out[(string) $taskId] = ['object' => $object, 'instance' => $reached['instance'], 'vtodoUid' => $vtodoUid];
            }
        }

        return $out;
    }

    /**
     * The instance a task in this calendar is reached through: the one the
     * task list overview shows, else the strongest of the given instances of
     * this list. A dismissed or hidden share is skipped either way.
     *
     * @param  array<mixed>  $candidateInstanceIds
     */
    private function instanceFor(string $username, int $calendarId, array $candidateInstanceIds): ?CalendarInstance
    {
        return $this->collectionAccess->accessibleInstances($username, CollectionKind::TaskList)
            ->first(fn (CalendarInstance $listed): bool => (int) $listed->calendarid === $calendarId)
            ?? $this->collectionAccess->visibleHighestAccess(
                $username,
                CalendarInstance::query()->whereIn('id', $candidateInstanceIds)->orderBy('id')->get(),
            )->first();
    }

    /**
     * @param  iterable<CalendarObject>  $objects
     */
    private function firstWithComponent(iterable $objects, string $uid): ?CalendarObject
    {
        foreach ($objects as $object) {
            if (($this->mapper->toTask($object, '', $uid)['uid'] ?? null) === $uid) {
                return $object;
            }
        }

        return null;
    }

    /**
     * @return list<string>
     */
    private function accessiblePrincipalUris(string $username): array
    {
        $uris = [$this->principalUri($username)];
        foreach ($this->groups->allowedGroupSlugs($username) as $slug) {
            $uris[] = AdminConstants::GROUP_PREFIX.$slug;
        }

        return $uris;
    }

    private function principalUri(string $username): string
    {
        return 'principals/'.$username;
    }
}
