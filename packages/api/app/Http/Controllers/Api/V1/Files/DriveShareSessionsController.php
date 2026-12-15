<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Files;

use App\Exceptions\ApiHttpException;
use App\Services\Drive\DriveShareService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

final class DriveShareSessionsController
{
    public function __construct(private DriveShareService $shares) {}

    public function store(Request $request): JsonResponse
    {
        $body = $this->body($request);
        $token = $body['token'] ?? null;
        $password = is_string($body['password'] ?? null) ? $body['password'] : null;
        if (! is_string($token)) {
            throw new ApiHttpException(400, 'token is required.', 'bad_request');
        }

        return response()->json($this->shares->createSessionFromPublicToken($token, $password, (string) $request->ip()));
    }

    /**
     * @return array<string, mixed>
     */
    private function body(Request $request): array
    {
        $payload = $request->json()->all();

        return $payload;
    }
}
