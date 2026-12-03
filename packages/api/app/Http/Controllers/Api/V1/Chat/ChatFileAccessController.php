<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Chat;

use App\Http\Middleware\AuthenticateWgwApi;
use App\Http\Requests\Api\V1\ChatFileAccessRequest;
use App\Services\Chat\ChatFileAccessChecker;
use Illuminate\Http\JsonResponse;

/**
 * Chat file attachments (#1625): who can already open these Drive files.
 */
final class ChatFileAccessController
{
    public function __construct(private readonly ChatFileAccessChecker $checker) {}

    public function show(ChatFileAccessRequest $request, string $channelId): JsonResponse
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        return response()->json($this->checker->check((string) $principal['username'], $channelId, $request->nodeIds()));
    }
}
