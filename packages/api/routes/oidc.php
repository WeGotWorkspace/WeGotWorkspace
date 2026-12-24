<?php

declare(strict_types=1);

use App\Http\Controllers\Oidc\OidcCallbackController;
use Illuminate\Support\Facades\Route;

/*
|--------------------------------------------------------------------------
| OIDC relying-party layer (Epic #2569, chunk A)
|--------------------------------------------------------------------------
| Loaded from bootstrap/app.php under the `api/v1` prefix and `api` group.
| One generic callback for every purpose. The limiter keys on the client
| address only (never on `state`, which a caller can make up), and it runs
| before the flow lookup and any outbound request.
*/

Route::get('oidc/callback', OidcCallbackController::class)
    ->middleware('throttle:30,1')
    ->name('oidc.callback');
