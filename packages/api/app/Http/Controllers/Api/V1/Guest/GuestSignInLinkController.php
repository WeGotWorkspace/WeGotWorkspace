<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Guest;

use App\Http\Requests\Api\V1\GuestSignInLinkRequest;
use App\Services\Guest\GuestSignInLinks;
use Illuminate\Http\JsonResponse;

/** Asks for a guest sign-in link (Epic #2840). Same answer for every address. */
final class GuestSignInLinkController
{
    public function __construct(private GuestSignInLinks $links) {}

    public function __invoke(GuestSignInLinkRequest $request): JsonResponse
    {
        $this->links->request((string) $request->validated('email'), (string) $request->ip());

        return response()->json(['ok' => true]);
    }
}
