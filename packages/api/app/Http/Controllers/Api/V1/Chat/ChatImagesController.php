<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Chat;

use App\Http\Middleware\AuthenticateWgwApi;
use App\Http\Requests\Api\V1\ChatImageCreateRequest;
use App\Services\Chat\ChatAttachmentsService;
use Illuminate\Http\JsonResponse;

/**
 * Chat images (#2495): stores the caller's uploaded blob in the channel's
 * hidden folder; the returned nodeId goes on the next message create.
 */
final class ChatImagesController
{
    public function __construct(private readonly ChatAttachmentsService $attachments) {}

    public function store(ChatImageCreateRequest $request, string $channelId): JsonResponse
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        return response()->json($this->attachments->storeImage(
            (string) $principal['username'],
            $channelId,
            $request->blobId(),
            $request->fileName(),
        ), 201);
    }
}
