<?php

declare(strict_types=1);

use App\Http\Controllers\Mcp\McpProbeController;
use App\Http\Controllers\Mcp\OAuthMetadataController;
use App\Http\Controllers\Mcp\OAuthRegisterController;
use App\Http\Controllers\Mcp\OAuthSessionController;
use App\Http\Controllers\Native\NativeAuthorizeController;
use App\Http\Middleware\EnsureWebSignInExpected;
use App\Http\Middleware\RejectSpaJwtOnMcp;
use App\Http\Middleware\TouchMcpSession;
use App\Http\RateLimiting\WgwApiRateLimiters;
use App\Mcp\Servers\WorkspaceServer;
use App\Services\Native\NativeClient;
use Illuminate\Support\Facades\Route;
use Laravel\Mcp\Facades\Mcp;

Route::get('/.well-known/oauth-authorization-server', [OAuthMetadataController::class, 'authorizationServer'])
    ->name('mcp.oauth.authorization-server');
Route::get('/.well-known/oauth-authorization-server/{path}', [OAuthMetadataController::class, 'authorizationServer'])
    ->where('path', '.*');
Route::get('/.well-known/oauth-protected-resource', [OAuthMetadataController::class, 'protectedResource'])
    ->name('mcp.oauth.protected-resource');
Route::get('/.well-known/oauth-protected-resource/{path}', [OAuthMetadataController::class, 'protectedResource'])
    ->where('path', '.*')
    ->name('mcp.oauth.protected-resource.nested');

Route::get('/oauth/session', [OAuthSessionController::class, 'show'])
    ->middleware(['web', EnsureWebSignInExpected::class])
    ->name('login');
Route::post('/oauth/session', [OAuthSessionController::class, 'store'])
    ->middleware(['web', EnsureWebSignInExpected::class])
    ->name('mcp.oauth.session');

// Sign-in of a native client (docs/architecture/native-clients.md), after the same web sign-in.
Route::get(NativeClient::AUTHORIZE_PATH, [NativeAuthorizeController::class, 'show'])
    ->middleware(['web', 'throttle:60,1,native-authorize']);
Route::post(NativeClient::AUTHORIZE_PATH, [NativeAuthorizeController::class, 'store'])
    ->middleware(['web', 'throttle:60,1,native-authorize']);

Route::post('/oauth/register', OAuthRegisterController::class)
    ->middleware('throttle:10,1');

Mcp::web('/mcp', WorkspaceServer::class)->middleware([
    RejectSpaJwtOnMcp::class,
    'auth:api',
    // An invited guest never uses MCP (Epic #2840): no password verifies for them, and this
    // refuses a token that exists anyway. ExternalRouteInventoryTest pins it.
    'wgw.not-external',
    'throttle:'.WgwApiRateLimiters::API,
    TouchMcpSession::class,
]);

// Replace laravel/mcp's GET/DELETE 405. Claude.ai probes GET /mcp as a protected
// resource and expects RFC 9728 (401 + WWW-Authenticate), not an empty 405.
Route::match(['GET', 'HEAD'], '/mcp', [McpProbeController::class, 'challenge']);
Route::options('/mcp', [McpProbeController::class, 'options']);
