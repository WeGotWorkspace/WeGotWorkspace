<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Native;

use App\Exceptions\ApiHttpException;
use App\Services\Native\NativeTokens;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;

/** The token endpoint of a native client. It reads the JSON or form body only, never a cookie or the query. */
final class TokensController
{
    private const MAX_LENGTH = 512;

    public function __construct(private readonly NativeTokens $tokens) {}

    public function store(Request $request): JsonResponse
    {
        $body = match ($this->field($request, 'grant_type')) {
            'authorization_code' => $this->tokens->exchange(
                $this->field($request, 'code'),
                $this->field($request, 'client_id'),
                $this->field($request, 'redirect_uri'),
                $this->field($request, 'code_verifier'),
            ),
            'refresh_token' => $this->tokens->refresh($this->field($request, 'refresh_token')),
            default => throw new ApiHttpException(400, 'grant_type must be authorization_code or refresh_token.', 'unsupported_grant_type'),
        };

        return response()->json($body)->header('Cache-Control', 'no-store');
    }

    public function revoke(Request $request): Response
    {
        $this->tokens->revoke($this->field($request, 'refresh_token'));

        return response()->noContent();
    }

    private function field(Request $request, string $name): string
    {
        $value = ($request->isJson() ? $request->json() : $request->request)->all()[$name] ?? null;
        if (! is_string($value) || $value === '' || strlen($value) > self::MAX_LENGTH) {
            throw new ApiHttpException(400, $name.' is required.', 'invalid_request');
        }

        return $value;
    }
}
