<?php

declare(strict_types=1);

namespace Tests\Feature\Front;

use Illuminate\Support\Facades\File;
use Tests\Support\UiDistFixture;
use Tests\TestCase;

/**
 * The front route (UI files and WebDAV) runs without a session. Before install the
 * root service worker precaches /assets/* through PHP while the wizard runs; each of
 * those requests used to read the installer's file session and write it back without
 * the installer's lock, so a precache response could undo the database step (#3115).
 */
final class FrontRouteSessionTest extends TestCase
{
    private ?string $repoRoot = null;

    private string $sessionDir = '';

    protected function setUp(): void
    {
        parent::setUp();

        $this->sessionDir = sys_get_temp_dir().'/wgw-front-sessions-'.uniqid('', true);
        File::ensureDirectoryExists($this->sessionDir);
        config([
            'session.driver' => 'file',
            'session.files' => $this->sessionDir,
        ]);
        $this->repoRoot = UiDistFixture::bootstrapMonorepoLayout(sys_get_temp_dir().'/wgw-front-'.uniqid('', true));
    }

    protected function tearDown(): void
    {
        if ($this->repoRoot !== null) {
            UiDistFixture::removeTree($this->repoRoot);
            $this->repoRoot = null;
        }
        if ($this->sessionDir !== '') {
            File::deleteDirectory($this->sessionDir);
            $this->sessionDir = '';
        }

        parent::tearDown();
    }

    public function test_front_requests_leave_the_installer_session_alone(): void
    {
        $cookieName = (string) config('session.cookie');
        $started = $this->postJson('/api/v1/installer/action', ['action' => 'welcome_next'])
            ->assertOk()
            ->assertJsonPath('ok', true);
        $sessionId = (string) $started->getCookie($cookieName)?->getValue();
        $this->assertNotSame('', $sessionId);
        $sessionFile = $this->sessionDir.'/'.$sessionId;
        $this->assertFileExists($sessionFile);
        $before = (string) md5_file($sessionFile);

        foreach (['/install/', '/assets/missing-chunk.js', '/'] as $path) {
            $response = $this->withCookie($cookieName, $sessionId)->get($path);
            $response->assertCookieMissing($cookieName);
            $response->assertCookieMissing('XSRF-TOKEN');
        }

        clearstatcache(true, $sessionFile);
        $this->assertSame($before, md5_file($sessionFile), 'a front request rewrote the installer session');
        $this->assertSame([$sessionId], array_map(static fn ($file): string => $file->getFilename(), File::files($this->sessionDir)));
    }

    public function test_installer_routes_still_keep_their_session(): void
    {
        $cookieName = (string) config('session.cookie');
        $first = $this->postJson('/api/v1/installer/action', ['action' => 'welcome_next'])->assertOk();
        $sessionId = (string) $first->getCookie($cookieName)?->getValue();

        $this->withCookie($cookieName, $sessionId)
            ->getJson('/api/v1/installer/bootstrap')
            ->assertOk()
            ->assertJsonPath('state.step', 'requirements');
    }
}
