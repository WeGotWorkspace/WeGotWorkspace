<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Admin;

use App\Exceptions\ApiHttpException;
use App\Http\Support\ListResponse;
use App\Services\Federation\Provider\ManualClients;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use InvalidArgumentException;

/**
 * Manual clients of the home identity provider, for relying parties that are
 * not workspaces. The secret of a confidential client is returned once.
 */
final class FederationClientsController
{
    public function __construct(private ManualClients $clients) {}

    public function index(): JsonResponse
    {
        $clients = $this->clients->all();

        return ListResponse::json($clients, legacy: ['clients' => $clients]);
    }

    public function store(Request $request): JsonResponse
    {
        try {
            $body = $this->clients->create($request->json()->all());
        } catch (InvalidArgumentException $e) {
            throw new ApiHttpException(400, $e->getMessage(), 'bad_request');
        }

        return response()->json($body, 201)->withHeaders(['Cache-Control' => 'no-store']);
    }

    public function destroy(string $clientId): Response
    {
        if (! $this->clients->delete($clientId)) {
            throw new ApiHttpException(404, 'No such client.', 'not_found');
        }

        return response()->noContent();
    }
}
