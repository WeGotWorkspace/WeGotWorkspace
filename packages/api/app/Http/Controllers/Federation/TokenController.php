<?php

declare(strict_types=1);

namespace App\Http\Controllers\Federation;

use App\Services\Federation\Provider\TokenEndpoint;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

final class TokenController
{
    public function __invoke(Request $request, TokenEndpoint $token): JsonResponse
    {
        return $token->handle($request);
    }
}
