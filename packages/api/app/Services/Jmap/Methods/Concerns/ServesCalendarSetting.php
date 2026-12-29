<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods\Concerns;

use App\Exceptions\ApiHttpException;
use App\Services\Calendars\CalendarSettingsObjects;
use App\Services\Jmap\JmapCapabilities;

/**
 * `/get`, `/changes` and `/set` of one calendar settings singleton (#3228).
 * The using class names the type in {@see self::type()} and holds
 * `$settings`. The singleton has id `singleton`; it cannot be created or
 * destroyed.
 */
trait ServesCalendarSetting
{
    use ServesComputedList;
    use ValidatesSetArguments;

    abstract protected static function type(): string;

    public static function capability(): string
    {
        return JmapCapabilities::CALENDAR_SETTINGS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function settingGet(string $username, array $args): array
    {
        return $this->computedGet($username, $args, [
            'state' => $this->settings->state($username),
            'list' => [$this->settings->object(static::type(), $username)],
        ]);
    }

    /**
     * Any other state than the current one: the singleton may have changed.
     *
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function settingChanges(string $username, array $args): array
    {
        $since = $this->sinceState($args);
        $state = $this->settings->state($username);

        return [
            'accountId' => $username,
            'oldState' => $since,
            'newState' => $state,
            'hasMoreChanges' => false,
            'created' => [],
            'updated' => $since === $state ? [] : [CalendarSettingsObjects::SINGLETON],
            'destroyed' => [],
        ];
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function settingSet(string $username, array $args): array
    {
        $oldState = $this->settings->state($username);
        $this->guardIfInState($args, $oldState);
        [$create, $update, $destroy] = $this->setOperations($args);

        $notCreated = $notUpdated = $notDestroyed = [];
        $updated = [];
        foreach (array_keys($create) as $creationId) {
            $notCreated[(string) $creationId] = ['type' => 'singleton', 'description' => static::type().' has one object only.'];
        }
        foreach ($update as $id => $patch) {
            $id = (string) $id;
            if ($id !== CalendarSettingsObjects::SINGLETON) {
                $notUpdated[$id] = ['type' => 'notFound'];

                continue;
            }
            try {
                if (! is_array($patch) || (array_is_list($patch) && $patch !== [])) {
                    throw new ApiHttpException(400, 'The patch must be an object.', 'invalidPatch');
                }
                $this->settings->update(static::type(), $username, $patch);
                // RFC 8620 §5.3: the server sends the properties it set or changed.
                $updated[$id] = $this->settings->object(static::type(), $username);
            } catch (ApiHttpException $e) {
                $notUpdated[$id] = self::setError($e);
            }
        }
        foreach ($destroy as $id) {
            if (is_string($id) && $id !== '') {
                $notDestroyed[$id] = ['type' => 'singleton', 'description' => static::type().' cannot be destroyed.'];
            }
        }

        return [
            'accountId' => $username,
            'oldState' => $oldState,
            'newState' => $updated === [] ? $oldState : $this->settings->state($username),
            'created' => [],
            'updated' => $updated === [] ? (object) [] : $updated,
            'destroyed' => [],
            'notCreated' => $notCreated,
            'notUpdated' => $notUpdated,
            'notDestroyed' => $notDestroyed,
        ];
    }
}
