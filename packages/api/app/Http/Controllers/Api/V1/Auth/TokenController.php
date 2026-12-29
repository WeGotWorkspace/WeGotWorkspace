<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Auth;

use App\Http\Requests\Api\V1\AuthTokenRequest;
use App\Http\Resources\Api\V1\AuthTokenResource;
use App\Services\Auth\AuthTokenService;
use App\Services\Auth\RefreshCookie;
use Illuminate\Http\JsonResponse;

final class TokenController
{
    public function __construct(
        private AuthTokenService $authTokens,
        private RefreshCookie $refreshCookie,
    ) {}

    public function __invoke(AuthTokenRequest $request): JsonResponse
    {
        $validated = $request->validated();
        $payload = $this->authTokens->issueFromCredentials(
            (string) $validated['username'],
            (string) $validated['password'],
            (string) $request->ip(),
            $request->getHost(),
        );

        if (isset($payload['status'])) {
            // Two-factor is on, or the policy asks to set it up: a challenge, no tokens and no cookie.
            return response()->json($payload);
        }

        return (new AuthTokenResource($payload))->response()
            ->withCookie($this->refreshCookie->issue($payload['refresh_token']));
    }
}
