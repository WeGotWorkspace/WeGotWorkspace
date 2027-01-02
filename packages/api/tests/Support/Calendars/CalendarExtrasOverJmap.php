<?php

declare(strict_types=1);

namespace Tests\Support\Calendars;

/**
 * `$this->calendarExtrasAs('bob')`: REST-shaped calendar settings and scheduling
 * inbox helpers over `POST /api/v1/jmap` (see {@see CalendarExtrasJmapClient}).
 */
trait CalendarExtrasOverJmap
{
    /**
     * @param  string  $accountId  the JMAP account, the username
     * @param  string|null  $token  a bearer token for it; one is issued when null
     */
    protected function calendarExtrasAs(string $accountId, ?string $token = null): CalendarExtrasJmapClient
    {
        $token ??= $this->issueBearerTokenFor($accountId);

        return new CalendarExtrasJmapClient(
            $accountId,
            fn (array $body) => $this->withBearer($token)->postJson('/api/v1/jmap', $body),
        );
    }
}
