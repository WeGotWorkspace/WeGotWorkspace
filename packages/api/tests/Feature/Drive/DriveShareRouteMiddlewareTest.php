<?php

declare(strict_types=1);

namespace Tests\Feature\Drive;

use Illuminate\Session\Middleware\StartSession;
use Illuminate\Support\Facades\Route;
use Tests\TestCase;

/**
 * The share dialog loads FileSharePath/get over POST /jmap (#3223). That route must not depend
 * on Laravel StartSession — SESSION_DRIVER=database without a sessions table would otherwise 500.
 */
final class DriveShareRouteMiddlewareTest extends TestCase
{
    public function test_jmap_api_does_not_use_start_session_middleware(): void
    {
        $matched = null;
        foreach (Route::getRoutes() as $candidate) {
            if ($candidate->uri() === 'api/v1/jmap'
                && in_array('POST', $candidate->methods(), true)) {
                $matched = $candidate;
                break;
            }
        }

        $this->assertNotNull($matched, 'Expected POST api/v1/jmap to be registered');

        $middleware = $matched->gatherMiddleware();
        $this->assertNotContains(StartSession::class, $middleware);
        $this->assertFalse(
            collect($middleware)->contains(
                static fn (mixed $entry): bool => is_string($entry) && str_contains($entry, 'StartSession')
            )
        );
    }

    public function test_public_share_session_exchange_does_not_use_start_session_middleware(): void
    {
        $matched = null;
        foreach (Route::getRoutes() as $candidate) {
            if ($candidate->uri() === 'api/v1/files/share-sessions'
                && in_array('POST', $candidate->methods(), true)) {
                $matched = $candidate;
                break;
            }
        }

        $this->assertNotNull($matched, 'Expected POST api/v1/files/share-sessions to be registered');

        $middleware = $matched->gatherMiddleware();
        $this->assertNotContains(StartSession::class, $middleware);
    }
}
