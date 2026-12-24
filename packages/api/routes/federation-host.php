<?php

declare(strict_types=1);

use App\Http\Controllers\Api\V1\Admin\Federation\IdentitiesController;
use App\Http\Controllers\Api\V1\Admin\Federation\InvitationsController;
use App\Http\Controllers\Api\V1\Admin\Federation\PartnersController;
use Illuminate\Support\Facades\Route;

/*
|--------------------------------------------------------------------------
| Host admin API for federation (Epic #2569, chunk C)
|--------------------------------------------------------------------------
| Org admin only. No route here signs anyone in: the sign-in start and callback are chunk D.
| Its own file, so the other federation chunks edit `routes/` without meeting this one.
*/

Route::middleware(['api'])->prefix('api/v1')->group(function (): void {
    Route::middleware(['wgw.auth', 'throttle:wgw-api', 'wgw.role:admin'])->prefix('admin/federation')->group(function (): void {
        Route::get('partners', [PartnersController::class, 'index']);
        Route::post('partners', [PartnersController::class, 'store']);
        Route::post('partners/{partner}/approve', [PartnersController::class, 'approve']);
        Route::post('partners/{partner}/suspend', [PartnersController::class, 'suspend']);
        Route::delete('partners/{partner}', [PartnersController::class, 'destroy']);
        Route::get('partners/{partner}/people', [PartnersController::class, 'people']);
        Route::post('partners/{partner}/invitations', [InvitationsController::class, 'store']);
        Route::put('invitations/{invitation}/teams', [InvitationsController::class, 'update']);
        Route::post('invitations/{invitation}/reissue', [InvitationsController::class, 'reissue']);
        Route::delete('invitations/{invitation}', [InvitationsController::class, 'destroy']);
        Route::post('identities/{identity}/block', [IdentitiesController::class, 'block']);
        Route::post('identities/{identity}/unblock', [IdentitiesController::class, 'unblock']);
    });
});
