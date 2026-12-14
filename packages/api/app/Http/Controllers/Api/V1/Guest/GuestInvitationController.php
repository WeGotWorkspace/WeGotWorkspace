<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Guest;

use App\Http\Requests\Api\V1\GuestInvitationAcceptRequest;
use App\Http\Resources\Api\V1\AuthTokenResource;
use App\Services\Auth\RefreshCookie;
use App\Services\Guest\GuestInvitationAccept;
use Illuminate\Http\JsonResponse;

/** Accepts an invitation to a document as a guest (Epic #2840): the normal token pair and the shared item. */
final class GuestInvitationController
{
    public function __construct(
        private GuestInvitationAccept $invitations,
        private RefreshCookie $refreshCookie,
    ) {}

    public function __invoke(GuestInvitationAcceptRequest $request): JsonResponse
    {
        $displayName = $request->validated('displayName');
        $result = $this->invitations->accept(
            (string) $request->validated('token'),
            is_string($displayName) ? $displayName : null,
        );
        $body = (new AuthTokenResource($result['tokens']))->resolve($request);

        return response()->json([...$body, 'share' => $result['share']])->withCookie($this->refreshCookie->issue($result['tokens']['refresh_token']));
    }
}
