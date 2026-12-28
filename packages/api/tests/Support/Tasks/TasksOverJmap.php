<?php

declare(strict_types=1);

namespace Tests\Support\Tasks;

/**
 * `$this->tasksAs('bob')`: REST-shaped task helpers over `POST /api/v1/jmap`
 * (see {@see TasksJmapClient}). Use it in a test that uses
 * InteractsWithWgwBearerTokens (every WgwDatabaseTestCase does).
 */
trait TasksOverJmap
{
    /**
     * @param  string  $accountId  the JMAP account, the username
     * @param  string|null  $token  a bearer token for it; one is issued when null
     */
    protected function tasksAs(string $accountId, ?string $token = null): TasksJmapClient
    {
        $token ??= $this->issueBearerTokenFor($accountId);

        return new TasksJmapClient(
            $accountId,
            fn (array $body) => $this->withBearer($token)->postJson('/api/v1/jmap', $body),
        );
    }
}
