<?php

declare(strict_types=1);

use App\Http\Controllers\Api\V1\Admin\FederationClientsController;
use App\Http\Controllers\Api\V1\Admin\FederationProviderController;
use App\Http\Controllers\Federation\AuthorizeController;
use App\Http\Controllers\Federation\ConsentController;
use App\Http\Controllers\Federation\DiscoveryController;
use App\Http\Controllers\Federation\LogoutController;
use App\Http\Controllers\Federation\TokenController;
use App\Http\Middleware\EnsureFederationProviderEnabled;
use Illuminate\Support\Facades\Route;

/*
|--------------------------------------------------------------------------
| Home workspace as identity provider (Epic #2569, chunk B)
|--------------------------------------------------------------------------
|
| Own file so the relying-party layer (chunk A) and this one do not share a
| route file. Registered from bootstrap/app.php `then:` and excluded from the
| `routes/web.php` front-controller catch-all, like the OAuth discovery paths.
| Every protocol route answers "not enabled" while the admin switch is off.
| No CORS: the host's server calls these, never a browser from another origin.
*/

Route::middleware([EnsureFederationProviderEnabled::class, 'throttle:120,1,oidc-discovery'])->group(function (): void {
    Route::get('/.well-known/openid-configuration', DiscoveryController::class)
        ->name('federation.discovery');
});

Route::prefix('oidc')->middleware([EnsureFederationProviderEnabled::class, 'throttle:60,1,oidc'])->group(function (): void {
    Route::get('authorize', AuthorizeController::class)->middleware('web')->name('federation.authorize');
    Route::post('token', TokenController::class)->name('federation.token');
    Route::match(['GET', 'POST'], 'logout', LogoutController::class)->middleware('web')->name('federation.logout');
    Route::get('consent', [ConsentController::class, 'show'])->middleware('web');
    Route::post('consent', [ConsentController::class, 'store'])->middleware('web');
});

// Admin API (org admin). Same stack as `routes/api.php` admin routes; documented in openapi.json.
Route::middleware(['api', 'wgw.auth', 'throttle:wgw-api', 'wgw.role:admin'])
    ->prefix('api/v1/admin/federation')
    ->group(function (): void {
        Route::get('provider', [FederationProviderController::class, 'show']);
        Route::put('provider', [FederationProviderController::class, 'update']);
        Route::get('clients', [FederationClientsController::class, 'index']);
        Route::post('clients', [FederationClientsController::class, 'store']);
        Route::delete('clients/{clientId}', [FederationClientsController::class, 'destroy'])
            ->where('clientId', '[A-Za-z0-9_-]{1,64}');
    });
