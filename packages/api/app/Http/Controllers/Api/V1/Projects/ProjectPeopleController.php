<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Projects;

use App\Http\Middleware\AuthenticateWgwApi;
use App\Services\Projects\ProjectPeople;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * `GET projects/{projectId}/people`: who pickers inside a Project's items offer (Epic #2841).
 * Open to the Project's collaborators as well as its Team members.
 */
final class ProjectPeopleController
{
    public function __construct(private readonly ProjectPeople $people) {}

    public function index(Request $request, string $project): JsonResponse
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        return response()->json(['list' => $this->people->list((string) ($principal['username'] ?? ''), $project)]);
    }
}
