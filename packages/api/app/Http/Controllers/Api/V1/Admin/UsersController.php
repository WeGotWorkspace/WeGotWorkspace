<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Admin;

use App\Exceptions\ApiHttpException;
use App\Http\Middleware\AuthenticateWgwApi;
use App\Http\Requests\Api\V1\AdminUserCreateRequest;
use App\Http\Requests\Api\V1\AdminUserUpdateRequest;
use App\Services\Admin\AdminUserProvisionerService;
use Illuminate\Http\Response;

final class UsersController
{
    public function __construct(private AdminUserProvisionerService $users) {}

    public function store(AdminUserCreateRequest $request): Response
    {
        $payload = $request->payload();

        try {
            $this->users->create(
                $payload['username'],
                $payload['password'],
                $payload['displayName'],
                $payload['email'],
                $payload['groups'],
                $payload['isAdmin'],
            );
        } catch (\InvalidArgumentException $e) {
            throw new ApiHttpException(400, $e->getMessage(), 'bad_request');
        }

        return response()->noContent();
    }

    public function update(AdminUserUpdateRequest $request, string $username): Response
    {
        /** @var array{username: string} $principal */
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        try {
            $this->users->update($username, $request->validated(), $principal['username']);
        } catch (\InvalidArgumentException $e) {
            throw new ApiHttpException(400, $e->getMessage(), 'bad_request');
        }

        return response()->noContent();
    }

    public function destroy(string $username): Response
    {
        try {
            $this->users->delete($username);
        } catch (\InvalidArgumentException $e) {
            throw new ApiHttpException(400, $e->getMessage(), 'bad_request');
        }

        return response()->noContent();
    }
}
