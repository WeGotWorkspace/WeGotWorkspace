<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Admin\Federation;

use App\Services\Federation\Host\FederatedIdentities;
use Illuminate\Http\JsonResponse;

/**
 * Host admin: block and unblock one person from another workspace (Epic #2569, chunk C).
 */
final class IdentitiesController
{
    public function __construct(private readonly FederatedIdentities $identities) {}

    public function block(string $identity): JsonResponse
    {
        return response()->json(['id' => (int) $identity, 'state' => $this->identities->block((int) $identity)->state]);
    }

    public function unblock(string $identity): JsonResponse
    {
        return response()->json(['id' => (int) $identity, 'state' => $this->identities->unblock((int) $identity)->state]);
    }
}
