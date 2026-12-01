<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\LinkPreviews;

use App\Exceptions\ApiHttpException;
use App\Http\Middleware\AuthenticateWgwApi;
use App\Http\Requests\Api\V1\LinkPreviewCreateRequest;
use App\Services\LinkPreviews\LinkPreviewImageStore;
use App\Services\LinkPreviews\LinkPreviewService;
use Illuminate\Http\JsonResponse;
use Symfony\Component\HttpFoundation\Response;

/**
 * Outside link previews for Meet chat (#2492).
 */
final class LinkPreviewsController
{
    public function __construct(
        private readonly LinkPreviewService $previews,
        private readonly LinkPreviewImageStore $images,
    ) {}

    public function store(LinkPreviewCreateRequest $request): JsonResponse
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        return response()->json($this->previews->create(
            $principal['username'],
            $request->url(),
            $request->getHost(),
        ));
    }

    /**
     * The route only matches 64 lowercase hex characters, and the id is
     * looked up in the table before any storage key is built.
     */
    public function image(string $imageId): Response
    {
        $image = $this->images->find($imageId);
        $bytes = $image !== null ? $this->images->read($image) : null;
        if ($image === null || $bytes === null) {
            throw new ApiHttpException(404, 'Image not found.', 'not_found');
        }

        return response($bytes, 200, [
            'Content-Type' => $image->mime,
            'Content-Length' => (string) strlen($bytes),
            'X-Content-Type-Options' => 'nosniff',
            'Content-Security-Policy' => "default-src 'none'; sandbox",
            'Cache-Control' => 'private, max-age=31536000, immutable',
        ]);
    }
}
