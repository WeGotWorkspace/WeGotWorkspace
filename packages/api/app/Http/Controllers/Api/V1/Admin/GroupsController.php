<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Admin;

use App\Exceptions\ApiHttpException;
use App\Http\Requests\Api\V1\AdminGroupCreateRequest;
use App\Http\Requests\Api\V1\AdminGroupUpdateRequest;
use App\Services\Admin\AdminGroupManagementService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;

final class GroupsController
{
    public function __construct(private AdminGroupManagementService $groups) {}

    public function store(AdminGroupCreateRequest $request): Response
    {
        $slugRaw = $request->slugValue();
        if ($slugRaw === '') {
            throw new ApiHttpException(400, 'Team name is required.', 'bad_request');
        }

        try {
            $slug = $this->groups->normalizeSlug($slugRaw);
            $this->groups->create($slug, $request->displayNameValue());
        } catch (\InvalidArgumentException $e) {
            throw new ApiHttpException(400, $e->getMessage(), 'bad_request');
        }

        return response()->noContent();
    }

    public function update(AdminGroupUpdateRequest $request, string $group): Response
    {
        $payload = $request->payload();

        try {
            $this->groups->update(
                $group,
                $payload['displayName'],
                $payload['members'],
            );
        } catch (\InvalidArgumentException $e) {
            throw new ApiHttpException(400, $e->getMessage(), 'bad_request');
        }

        return response()->noContent();
    }

    public function destroy(Request $request, string $group): JsonResponse
    {
        try {
            $deletedProjects = $this->groups->delete($group);
        } catch (\InvalidArgumentException $e) {
            throw new ApiHttpException(400, $e->getMessage(), 'bad_request');
        }

        return response()->json(['ok' => true, 'deletedProjects' => $deletedProjects]);
    }
}
