<?php

declare(strict_types=1);

use App\Http\Controllers\Api\V1\Guest\GuestInvitationController;
use App\Http\Controllers\Api\V1\Guest\GuestSessionController;
use App\Http\Controllers\Api\V1\Guest\GuestSignInLinkController;
use Illuminate\Support\Facades\Route;

/*
|--------------------------------------------------------------------------
| Invited external guests (Epic #2840)
|--------------------------------------------------------------------------
| Pre-auth: a guest asks for a sign-in link and redeems it. No guest exists until an
| invitation is accepted. Accepting one creates the guest and signs them in.
| Its own file, so the other chunks and #2841 edit `routes/` without meeting this one.
*/

Route::middleware(['api'])->prefix('api/v1')->group(function (): void {
    Route::post('auth/guest-sign-in-links', GuestSignInLinkController::class)->middleware('throttle:30,1,guest-sign-in');
    Route::post('auth/guest-sessions', GuestSessionController::class)->middleware('throttle:30,1,guest-session');
    Route::post('auth/guest-invitations/accept', GuestInvitationController::class)->middleware('throttle:30,1,guest-invitation');
    Route::post('auth/guest-invitations/accept', GuestInvitationController::class)->middleware('throttle:30,1,guest-invitation');
});
