<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Projects;

use App\Http\Middleware\AuthenticateWgwApi;
use App\Services\Projects\ProjectCollaborators;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;

/**
 * Collaborators from outside the organization on one Project (Epic #2841). Members of the
 * Project's Team list them; its team admins add and remove them.
 */
final class ProjectCollaboratorsController
{
    public function __construct(private readonly ProjectCollaborators $collaborators) {}

    public function index(Request $request, string $project): JsonResponse
    {
        return response()->json(['list' => $this->collaborators->list($this->username($request), $project)]);
    }

    public function store(Request $request, string $project): JsonResponse
    {
        return response()->json($this->collaborators->add($this->username($request), $project, $request->json()->all()), 201);
    }

    public function destroy(Request $request, string $project, string $username): Response
    {
        $this->collaborators->remove($this->username($request), $project, $username);

        return response()->noContent();
    }

    private function username(Request $request): string
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        return (string) $principal['username'];
    }
}
