<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Services\Calendars\CalendarSubscriptionService;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ChargesApiObjects;
use App\Services\Jmap\Methods\Concerns\ServesComputedList;
use App\Services\Jmap\Methods\Concerns\ValidatesSetArguments;

/**
 * CalendarSubscription/set (#3228). A create fetches the feed and copies its
 * events into a new Calendar (personal, or a Team's with `groupSlug`); a
 * destroy removes that Calendar. A subscription is not edited: rename or
 * recolor its Calendar with Calendar/set.
 */
final class CalendarSubscriptionSetMethod implements JmapMethodInterface
{
    use ChargesApiObjects;
    use ServesComputedList;
    use ValidatesSetArguments;

    private const CREATE_FIELDS = ['url' => 2048, 'name' => 255, 'color' => 32, 'groupSlug' => 64];

    public function __construct(private readonly CalendarSubscriptionService $subscriptions) {}

    public static function name(): string
    {
        return 'CalendarSubscription/set';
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
        $oldState = $this->subscriptions->read($username)['state'];
        $this->guardIfInState($args, $oldState);
        [$create, $update, $destroy] = $this->setOperations($args);

        $created = $notCreated = $notUpdated = $notDestroyed = [];
        $destroyed = [];
        foreach ($create as $creationId => $draft) {
            if (! $this->chargeApiObject($username)) {
                $notCreated[(string) $creationId] = self::budgetSpent();

                continue;
            }
            try {
                $created[(string) $creationId] = $this->subscriptions->create($username, $this->createPayload($draft));
            } catch (ApiHttpException $e) {
                $notCreated[(string) $creationId] = self::setError($e);
            }
        }
        foreach (array_keys($update) as $id) {
            $notUpdated[(string) $id] = ['type' => 'forbidden', 'description' => 'A subscription is not edited; change its Calendar with Calendar/set.'];
        }
        foreach ($destroy as $id) {
            if (! is_string($id) || $id === '') {
                continue;
            }
            if (! $this->chargeApiObject($username)) {
                $notDestroyed[$id] = self::budgetSpent();

                continue;
            }
            try {
                $this->subscriptions->destroy($username, $id);
                $destroyed[] = $id;
            } catch (ApiHttpException $e) {
                $notDestroyed[$id] = self::setError($e);
            }
        }

        return [
            'accountId' => $username,
            'oldState' => $oldState,
            'newState' => $this->subscriptions->read($username)['state'],
            'created' => $created === [] ? (object) [] : $created,
            'updated' => [],
            'destroyed' => $destroyed,
            'notCreated' => $notCreated,
            'notUpdated' => $notUpdated,
            'notDestroyed' => $notDestroyed,
        ];
    }

    /**
     * The REST create rules: `url` required; `name`, `color`, `groupSlug` optional.
     *
     * @return array{url: string, name?: string, color?: string|null, groupSlug?: string|null}
     */
    private function createPayload(mixed $draft): array
    {
        if (! is_array($draft) || array_is_list($draft) && $draft !== []) {
            throw new ApiHttpException(400, 'A subscription to create must be an object.', 'invalidProperties');
        }
        $unknown = array_values(array_diff(array_map('strval', array_keys($draft)), array_keys(self::CREATE_FIELDS)));
        if ($unknown !== []) {
            throw new ApiHttpException(400, 'Unknown field: '.implode(', ', $unknown).'.', 'invalidProperties', $unknown);
        }
        $payload = [];
        foreach (self::CREATE_FIELDS as $field => $max) {
            if (! array_key_exists($field, $draft) || ($draft[$field] === null && $field !== 'url')) {
                if (array_key_exists($field, $draft) && $field !== 'name') {
                    $payload[$field] = null;
                }

                continue;
            }
            $value = $draft[$field];
            if (! is_string($value) || $value === '' || strlen($value) > $max) {
                throw new ApiHttpException(400, $field.' must be a string of 1 to '.$max.' characters.', 'invalidProperties', [$field]);
            }
            $payload[$field] = $value;
        }
        if (! isset($payload['url'])) {
            throw new ApiHttpException(400, 'url is required.', 'invalidProperties', ['url']);
        }

        return $payload;
    }
}
