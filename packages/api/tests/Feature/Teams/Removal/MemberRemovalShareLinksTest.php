<?php

declare(strict_types=1);

namespace Tests\Feature\Teams\Removal;

use Illuminate\Testing\TestResponse;
use Tests\Support\WgwDatabaseTestCase;

/**
 * #2887: the public links C made on the Team's Project folder while a member. After removal the
 * link no longer opens a session, a session opened before no longer reads, and A's own link on
 * the same folder is unaffected.
 */
final class MemberRemovalShareLinksTest extends WgwDatabaseTestCase
{
    use ReadsTeamContent;
    use TeamRemovalWorld;

    private const FOLDER = '/groups/t1/Launch';

    public function test_a_link_c_made_stops_working_when_c_leaves_the_team(): void
    {
        $this->seedContentBeforeC();
        $this->addToTeam('fred');
        $fredFolder = $this->publicLink('fred', self::FOLDER);
        $fredFile = $this->publicLink('fred', self::FOLDER.'/plan.md');
        $bobLink = $this->publicLink('bob', self::FOLDER);
        $fredSession = $this->guestSession($fredFolder);
        $this->assertSame(200, $this->asGuest($fredSession, self::FOLDER)->status(), 'the link works while C is a member');

        $this->removeFromTeam('fred');

        $this->assertNotSame(200, $this->flushHeaders()->postJson('/api/v1/files/share-sessions', ['token' => $fredFolder])->status(), 'folder link, new session');
        $this->assertNotSame(200, $this->flushHeaders()->postJson('/api/v1/files/share-sessions', ['token' => $fredFile])->status(), 'file link, new session');
        $this->assertNotSame(200, $this->asGuest($fredSession, self::FOLDER)->status(), 'folder link, session opened before');
        $this->assertSame(200, $this->postJson('/api/v1/files/share-sessions', ['token' => $bobLink])->status(), 'the link of A is unaffected');
        $this->assertSame([], (array) $this->asUser('fred')->shareJmap('GET', '/api/v1/files/shares')->json('data'), 'C lists no shares');
    }

    private function publicLink(string $user, string $path): string
    {
        return (string) $this->asUser($user)->shareJmap('POST', '/api/v1/files/shares', ['path' => $path, 'kind' => 'public', 'defaultAccess' => 'view'])
            ->assertCreated()->json('data.publicToken');
    }

    private function guestSession(string $token): string
    {
        return (string) $this->flushHeaders()->postJson('/api/v1/files/share-sessions', ['token' => $token])->assertOk()->json('access_token');
    }

    private function asGuest(string $jwt, string $path): TestResponse
    {
        return $this->withBearer($jwt)->getJson('/api/v1/files/children?path='.urlencode($path));
    }
}
