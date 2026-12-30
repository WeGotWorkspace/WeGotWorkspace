<?php

declare(strict_types=1);

namespace Tests\Support\Threads;

/**
 * `threadsAs('bob')`: a {@see ThreadsJmapClient} signed in as that user (#3224).
 */
trait ThreadsOverJmap
{
    protected function threadsAs(string $accountId, ?string $token = null): ThreadsJmapClient
    {
        $token ??= $this->issueBearerTokenFor($accountId);

        return new ThreadsJmapClient(
            $accountId,
            fn (array $body) => $this->withBearer($token)->postJson('/api/v1/jmap', $body),
        );
    }
}
