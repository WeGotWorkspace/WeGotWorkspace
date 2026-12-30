<?php

declare(strict_types=1);

namespace Tests\Support\Projects;

/**
 * `$this->asUser('bob')->projects()->create([...])`: Projects calls over `POST /api/v1/jmap`
 * (#3226) as whoever the test case acts as, answered in the old REST shape
 * ({@see ProjectsJmapClient}).
 */
trait ProjectsOverJmap
{
    protected function projects(): ProjectsJmapClient
    {
        return new ProjectsJmapClient(
            fn (string $uri, ?array $body) => $body === null ? $this->getJson($uri) : $this->postJson($uri, $body),
        );
    }
}
