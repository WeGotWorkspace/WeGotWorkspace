<?php

declare(strict_types=1);

namespace Tests\Support\Calendars;

use App\Services\Jmap\JmapCapabilities;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;

/**
 * REST-shaped calendar settings and scheduling inbox helpers built on real
 * `POST /api/v1/jmap` requests (#3228). Tests that used the REST routes
 * `calendars/scheduling/*`, `calendars/subscriptions`, `calendars/working-hours`,
 * `calendars/availability` and `calendars/reply-mailbox` keep their assertions:
 * bodies come back in the REST shape (a singleton without its `id`).
 */
final class CalendarExtrasJmapClient
{
    /**
     * @param  \Closure(array<string, mixed>): TestResponse<Response>  $post  posts one JMAP request body
     */
    public function __construct(
        private readonly string $accountId,
        private readonly \Closure $post,
    ) {}

    // ---- Scheduling inbox -----------------------------------------------------

    /** REST `GET calendars/scheduling/notifications`: `{list}`, one page per query. */
    public function schedulingNotifications(): CalendarJmapResult
    {
        return $this->listOf('CalendarSchedulingNotification', true);
    }

    /**
     * REST `POST calendars/scheduling/notifications/{id}/respond`.
     *
     * @param  array<string, mixed>  $payload
     */
    public function respond(string $notificationId, array $payload): CalendarJmapResult
    {
        [$args, $error, $raw, $status] = $this->call('CalendarSchedulingNotification/respond', ['id' => $notificationId] + $payload);

        return new CalendarJmapResult($error === null ? (array) $args['notification'] : [], $error, $raw, $status);
    }

    /** REST `DELETE calendars/scheduling/notifications/{id}`. */
    public function dismiss(string $notificationId): CalendarJmapResult
    {
        return $this->set('CalendarSchedulingNotification', ['destroy' => [$notificationId]], 'notDestroyed', $notificationId);
    }

    /** REST `GET calendars/scheduling/invitees`: `{list, canSubmitEmail}`. */
    public function invitees(): CalendarJmapResult
    {
        [$args, $error, $raw, $status] = $this->call('CalendarInvitee/get', ['ids' => null]);
        if ($error !== null) {
            return new CalendarJmapResult([], $error, $raw, $status);
        }
        $list = array_map(static function (array $person): array {
            unset($person['id']);

            return $person;
        }, self::list($args));

        return new CalendarJmapResult(['list' => $list, 'canSubmitEmail' => $args['canSubmitEmail']], null, $raw);
    }

    // ---- Subscriptions --------------------------------------------------------

    /** REST `GET calendars/subscriptions`: `{list}`. */
    public function subscriptions(): CalendarJmapResult
    {
        return $this->listOf('CalendarSubscription', false);
    }

    /** REST `GET calendars/subscriptions/{id}`. */
    public function subscription(string $id): CalendarJmapResult
    {
        [$args, $error, $raw, $status] = $this->call('CalendarSubscription/get', ['ids' => [$id]]);
        if ($error !== null) {
            return new CalendarJmapResult([], $error, $raw, $status);
        }
        $found = self::list($args);

        return $found === []
            ? new CalendarJmapResult([], ['type' => 'notFound'], $raw)
            : new CalendarJmapResult($found[0], null, $raw);
    }

    /**
     * REST `POST calendars/subscriptions`.
     *
     * @param  array<string, mixed>  $payload
     */
    public function subscribe(array $payload): CalendarJmapResult
    {
        [$args, $error, $raw, $status] = $this->call('CalendarSubscription/set', ['create' => ['new' => $payload]]);
        if ($error !== null) {
            return new CalendarJmapResult([], $error, $raw, $status);
        }
        if (isset($args['notCreated']['new'])) {
            return new CalendarJmapResult([], (array) $args['notCreated']['new'], $raw);
        }

        return new CalendarJmapResult((array) $args['created']['new'], null, $raw);
    }

    /** REST `POST calendars/subscriptions/{id}/refresh`. */
    public function refreshSubscription(string $id): CalendarJmapResult
    {
        [$args, $error, $raw, $status] = $this->call('CalendarSubscription/refresh', ['ids' => [$id]]);
        if ($error !== null) {
            return new CalendarJmapResult([], $error, $raw, $status);
        }
        if (isset($args['notRefreshed'][$id])) {
            return new CalendarJmapResult([], (array) $args['notRefreshed'][$id], $raw);
        }

        return new CalendarJmapResult((array) $args['refreshed'][$id], null, $raw);
    }

    /** REST `DELETE calendars/subscriptions/{id}`. */
    public function unsubscribe(string $id): CalendarJmapResult
    {
        return $this->set('CalendarSubscription', ['destroy' => [$id]], 'notDestroyed', $id);
    }

    // ---- Settings singletons -------------------------------------------------

    /** REST `GET calendars/working-hours`, `calendars/availability` or `calendars/reply-mailbox`. */
    public function setting(string $type): CalendarJmapResult
    {
        [$args, $error, $raw, $status] = $this->call($type.'/get', ['ids' => ['singleton']]);
        if ($error !== null) {
            return new CalendarJmapResult([], $error, $raw, $status);
        }

        return new CalendarJmapResult(self::withoutId(self::list($args)[0] ?? []), null, $raw);
    }

    /**
     * REST `PUT` of a settings singleton: the body is the patch.
     *
     * @param  array<string, mixed>|mixed  $patch
     */
    public function updateSetting(string $type, mixed $patch): CalendarJmapResult
    {
        [$args, $error, $raw, $status] = $this->call($type.'/set', ['update' => ['singleton' => $patch]]);
        if ($error !== null) {
            return new CalendarJmapResult([], $error, $raw, $status);
        }
        if (isset($args['notUpdated']['singleton'])) {
            return new CalendarJmapResult([], (array) $args['notUpdated']['singleton'], $raw);
        }

        return new CalendarJmapResult(self::withoutId((array) $args['updated']['singleton']), null, $raw);
    }

    /** REST `POST calendars/reply-mailbox/test`. */
    public function testReplyMailbox(): CalendarJmapResult
    {
        [$args, $error, $raw, $status] = $this->call('CalendarReplyMailbox/test', []);

        return new CalendarJmapResult($error === null ? self::withoutId((array) $args['mailbox']) : [], $error, $raw, $status);
    }

    // ---- Plumbing ------------------------------------------------------------

    /**
     * @param  array<string, mixed>  $args
     * @return array{0: array<string, mixed>, 1: array<string, mixed>|null, 2: array<string, mixed>, 3: int}
     */
    public function call(string $method, array $args): array
    {
        [$responses, $error, $raw, $status] = $this->request([[$method, $args, 'c0']]);

        return [$responses[0] ?? [], $error, $raw, $status];
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     * @return array{0: list<array<string, mixed>>, 1: array<string, mixed>|null, 2: array<string, mixed>, 3: int}
     */
    public function request(array $calls): array
    {
        $calls = array_map(fn (array $call): array => [$call[0], ['accountId' => $this->accountId] + $call[1], $call[2]], $calls);
        // The inbox alone for inbox calls: a guest's Session has no calendar settings.
        $using = str_starts_with($calls[0][0], 'CalendarSchedulingNotification/')
            ? [JmapCapabilities::CORE, JmapCapabilities::CALENDAR_INBOX]
            : [JmapCapabilities::CORE, JmapCapabilities::CALENDAR_SETTINGS];
        $response = ($this->post)(['using' => $using, 'methodCalls' => $calls]);
        $raw = (array) $response->json();
        if ($response->getStatusCode() !== 200) {
            return [[], ['type' => (string) ($raw['type'] ?? 'http'), 'status' => $response->getStatusCode()] + $raw, $raw, $response->getStatusCode()];
        }
        $out = [];
        foreach ((array) ($raw['methodResponses'] ?? []) as $invocation) {
            if (is_array($invocation) && ($invocation[0] ?? null) === 'error') {
                return [[], (array) $invocation[1], $raw, 200];
            }
            $out[] = (array) ($invocation[1] ?? []);
        }

        return [$out, null, $raw, 200];
    }

    private function listOf(string $type, bool $paged): CalendarJmapResult
    {
        $calls = $paged
            ? [
                [$type.'/query', ['position' => 0, 'limit' => 100], 'q'],
                [$type.'/get', ['#ids' => ['resultOf' => 'q', 'name' => $type.'/query', 'path' => '/ids']], 'g'],
            ]
            : [[$type.'/get', ['ids' => null], 'g']];
        [$responses, $error, $raw, $status] = $this->request($calls);
        if ($error !== null) {
            return new CalendarJmapResult([], $error, $raw, $status);
        }

        return new CalendarJmapResult(['list' => self::list(end($responses) ?: [])], null, $raw);
    }

    /**
     * @param  array<string, mixed>  $args
     */
    private function set(string $type, array $args, string $failureKey, string $id): CalendarJmapResult
    {
        [$response, $error, $raw, $status] = $this->call($type.'/set', $args);
        if ($error !== null) {
            return new CalendarJmapResult([], $error, $raw, $status);
        }
        if (isset($response[$failureKey][$id])) {
            return new CalendarJmapResult([], (array) $response[$failureKey][$id], $raw);
        }

        return new CalendarJmapResult([], null, $raw);
    }

    /**
     * @param  array<string, mixed>  $args
     * @return list<array<string, mixed>>
     */
    private static function list(array $args): array
    {
        return array_values(array_filter((array) ($args['list'] ?? []), is_array(...)));
    }

    /**
     * @param  array<string, mixed>  $object
     * @return array<string, mixed>
     */
    private static function withoutId(array $object): array
    {
        unset($object['id']);

        return $object;
    }
}
