<?php

declare(strict_types=1);

namespace Tests\Feature\Installer;

use Illuminate\Http\Request;
use Illuminate\Routing\Route;
use Tests\TestCase;

/**
 * The wizard keeps its state in a file session. Two installer requests that
 * overlap must not write that state in turn, or the later writer drops the
 * other's step (the SQLite choice lost before install, #3115).
 */
final class InstallerSessionLockTest extends TestCase
{
    public function test_both_installer_routes_take_the_session_lock(): void
    {
        foreach (['GET' => '/api/v1/installer/bootstrap', 'POST' => '/api/v1/installer/action'] as $method => $uri) {
            $route = $this->app->make('router')->getRoutes()->match(Request::create($uri, $method));

            $this->assertInstanceOf(Route::class, $route);
            $this->assertNotNull($route->locksFor(), "$method $uri must lock the session");
            $this->assertGreaterThanOrEqual(10, (int) $route->waitsFor(), "$method $uri must wait for a running request");
        }
    }
}
