<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push;

use App\Models\CalendarInstance;
use App\Services\Calendars\CalendarCollectionAccess;
use App\Services\Calendars\CollectionKind;
use App\Services\Chat\ChatGroupDefaultChannelProvisioner;
use App\Services\Drive\DriveGroupResolver;
use App\Services\Jmap\Admin\AdminJmapGate;
use App\Services\Jmap\Capabilities\JmapCapabilitySet;
use App\Services\Jmap\FileNodes\FileNodeAccountSupport;
use Illuminate\Database\Eloquent\Collection;

/**
 * Per-user state of every push type (#1660, docs/architecture/jmap-push.md).
 *
 * The resolver loops the {@see PushSourceRegistry}: one small class per source (Epic #2525,
 * `Sources/`) says which types it owns, how it is gated and how its state is read. Each state
 * comes from the same code as that type's `Foo/get` (or, for tasks, the REST task list state):
 * a composite over the collections the user can access, so a state never covers data the user
 * cannot read. Every read is O(collections or roots the user can see); none scans change rows.
 *
 * Notes, calendars, chat and tasks are all CalDAV collections, so their
 * instances come from one read ({@see CalendarCollectionAccess::accessibleInstancesByKind()})
 * instead of one per source: that read repeats nothing per Team or per kind (#2243).
 *
 * The state strings and the id hashes are pinned by `JmapPushStateGoldenTest`.
 */
final class JmapPushStateResolver
{
    public function __construct(
        private readonly PushSourceRegistry $registry,
        private readonly CalendarCollectionAccess $calDavAccess,
        private readonly ChatGroupDefaultChannelProvisioner $teamChannels,
        private readonly DriveGroupResolver $groups,
        private readonly FileNodeAccountSupport $fileAccounts,
        private readonly JmapCapabilitySet $capabilities,
        private readonly AdminJmapGate $gate,
    ) {}

    /**
     * The requested types this instance serves, in id order. `null` means `*`.
     * Unknown names and types of a disabled app drop out, and so do the types of a
     * capability the user's Session leaves out (an external user, Epic #2840; a non-admin, #3230).
     *
     * @param  list<string>|null  $requested
     * @return list<string>
     */
    public function enabledTypes(?array $requested, string $username): array
    {
        $urns = $this->capabilities->without($this->gate->excludedJmapCapabilities($username))->supportedUrns();

        $types = [];
        foreach ($this->registry->sources() as $source) {
            if ($source->capability() !== null && ! in_array($source->capability(), $urns, true)) {
                continue;
            }
            if (! $source->enabled()) {
                continue;
            }
            foreach ($source->types() as $type) {
                if ($requested === null || in_array($type, $requested, true)) {
                    $types[] = $type;
                }
            }
        }

        return $types;
    }

    /**
     * @param  list<string>  $types  from {@see enabledTypes()}
     * @return array{
     *   states: array<string, array{state: string, hash: string}>,
     *   timings: array<string, float>
     * } timings are milliseconds per state source, plus `caldav` for the read the CalDAV sources share
     */
    public function resolve(string $username, array $types): array
    {
        /** @var array<string, PushState> $resolved */
        $resolved = [];
        $timings = [];
        $states = [];
        $context = new PushStateContext($username, $this->calDavInstances($username, $types, $timings), $this->fileAccounts);
        foreach ($types as $type) {
            $source = $this->registry->sourceOf($type);
            if (! isset($resolved[$source->name()])) {
                $started = hrtime(true);
                $resolved[$source->name()] = $source->state($context);
                $timings[$source->name()] = (hrtime(true) - $started) / 1e6;
            }
            $states[$type] = [
                'state' => $resolved[$source->name()]->state,
                'hash' => JmapPushEventId::hash($type, $resolved[$source->name()]->basis),
            ];
        }

        return ['states' => $states, 'timings' => $timings];
    }

    /**
     * The accessible instances of every CalDAV kind the types need, in one read. Like the
     * chat channel list, it first gives each of the user's Teams its default channel; like
     * the Notes and Tasks pushes before #2243, it does not provision the user's own collections.
     *
     * @param  list<string>  $types
     * @param  array<string, float>  $timings
     * @return array<string, Collection<int, CalendarInstance>> keyed by the kind's value
     */
    private function calDavInstances(string $username, array $types, array &$timings): array
    {
        $kinds = [];
        foreach ($types as $type) {
            $kind = $this->registry->sourceOf($type)->calDavKind();
            if ($kind !== null) {
                // `chat` and `meetcalls` read the same kind once.
                $kinds[$kind->value] = $kind;
            }
        }
        if ($kinds === []) {
            return [];
        }

        $started = hrtime(true);
        if (isset($kinds[CollectionKind::ChatChannel->value])) {
            // Same as ChatChannelRepository::accessibleChatInstances(): every Team gets its default channel on read.
            $this->teamChannels->ensureForGroupSlugs($this->groups->allowedGroupSlugs($username));
        }
        $instances = $this->calDavAccess->accessibleInstancesByKind($username, array_values($kinds));
        $timings['caldav'] = (hrtime(true) - $started) / 1e6;

        return $instances;
    }
}
