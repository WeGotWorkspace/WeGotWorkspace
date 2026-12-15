<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Auth;

use App\Http\Middleware\AuthenticateWgwApi;
use App\Http\Resources\Api\V1\PrincipalResource;
use App\Models\User;
use App\Services\Auth\Mfa\UserMfaService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

final class MeController
{
    public function __construct(private UserMfaService $mfa) {}

    public function __invoke(Request $request): JsonResponse
    {
        /** @var array{username: string, role: string} $principal */
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        // A share-link session (role guest) has no account, so no origin (Epic #2840).
        $principal['origin'] = $principal['role'] === 'guest' ? null : (string) (User::query()
            ->where('username', $principal['username'])
            ->value('origin') ?? User::ORIGIN_LOCAL);
        $principal['mfa'] = $this->mfa->status($principal['username']);

        return (new PrincipalResource($principal))->response();
    }
}
