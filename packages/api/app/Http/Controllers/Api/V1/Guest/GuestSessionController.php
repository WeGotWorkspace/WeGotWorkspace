<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Guest;

use App\Http\Requests\Api\V1\GuestSessionRequest;
use App\Http\Resources\Api\V1\AuthTokenResource;
use App\Services\Auth\RefreshCookie;
use App\Services\Guest\GuestSignInLinks;
use Illuminate\Http\JsonResponse;

/** Signs an invited guest in with a sign-in link (Epic #2840): the normal token pair, no DAV cookie. */
final class GuestSessionController
{
    public function __construct(
        private GuestSignInLinks $links,
        private RefreshCookie $refreshCookie,
    ) {}

    public function __invoke(GuestSessionRequest $request): JsonResponse
    {
        $payload = $this->links->consume((string) $request->validated('token'), (string) $request->ip());

        return (new AuthTokenResource($payload))->response()
            ->withCookie($this->refreshCookie->issue($payload['refresh_token']));
    }
}
