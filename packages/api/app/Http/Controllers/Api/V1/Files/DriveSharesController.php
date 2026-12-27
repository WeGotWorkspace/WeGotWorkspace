<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Files;

use App\Exceptions\ApiHttpException;
use App\Http\Middleware\AuthenticateWgwApi;
use App\Http\Support\ListResponse;
use App\Http\Support\ResourceResponse;
use App\Services\Drive\DriveSharePrincipalDirectoryService;
use App\Services\Drive\DriveShareService;
use App\Services\Drive\DriveShareShareeCheck;
use App\Services\Guest\GuestDocumentInvites;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

final class DriveSharesController
{
    public function __construct(
        private DriveShareService $shares,
        private DriveSharePrincipalDirectoryService $principalDirectory,
        private DriveShareShareeCheck $sharees,
        private GuestDocumentInvites $invites,
    ) {}

    public function index(Request $request): JsonResponse
    {
        $principal = $this->principal($request);

        $shares = $this->shares->listForOwner($principal['username'], $request->query('path'));

        return ListResponse::json($shares, legacy: ['data' => $shares]);
    }

    public function store(Request $request): JsonResponse
    {
        $principal = $this->principal($request);

        return ResourceResponse::withLegacyData($this->shares->createShare($principal['username'], $this->body($request)), 201);
    }

    public function show(Request $request, string $shareId): JsonResponse
    {
        $principal = $this->managingPrincipal($request, $shareId);

        return ResourceResponse::withLegacyData($this->shares->getShareForOwner($principal['username'], $shareId));
    }

    public function update(Request $request, string $shareId): JsonResponse
    {
        $principal = $this->managingPrincipal($request, $shareId);

        return ResourceResponse::withLegacyData($this->shares->updateShare($principal['username'], $shareId, $this->body($request)));
    }

    public function destroy(Request $request, string $shareId): JsonResponse
    {
        $principal = $this->managingPrincipal($request, $shareId);
        $this->shares->revokeShare($principal['username'], $shareId);

        return ResourceResponse::withLegacyData(['deleted' => true], legacy: 'Deleted');
    }

    public function sharedWithMe(Request $request): JsonResponse
    {
        $principal = $this->principal($request);

        $shares = $this->shares->sharedWithMe($principal['username']);

        return ListResponse::json($shares, legacy: ['data' => $shares]);
    }

    public function atPath(Request $request): JsonResponse
    {
        $principal = $this->principal($request);
        $path = $request->query('path');
        if (! is_string($path) || trim($path) === '') {
            throw new ApiHttpException(400, 'path is required.', 'bad_request');
        }

        return ResourceResponse::withLegacyData($this->shares->atPath($principal, $path));
    }

    public function revokeAllPublic(Request $request): JsonResponse
    {
        $principal = $this->principal($request);
        $path = $request->query('path');
        if (! is_string($path) || trim($path) === '') {
            throw new ApiHttpException(400, 'path is required.', 'bad_request');
        }

        return ResourceResponse::withLegacyData($this->shares->revokeAllPublicUnderPath($principal['username'], $path));
    }

    public function byPrincipal(Request $request): JsonResponse
    {
        $principal = $this->principal($request);
        $queryPrincipal = $request->query('principal');
        if (! is_string($queryPrincipal) || trim($queryPrincipal) === '') {
            throw new ApiHttpException(400, 'principal is required.', 'bad_request');
        }

        $scope = $request->query('scope');
        $scopePath = is_string($scope) && trim($scope) !== '' ? $scope : null;

        $found = $this->shares->byPrincipal($principal['username'], $queryPrincipal, $scopePath);
        $extra = $found;
        unset($extra['entries']);

        return ListResponse::json($found['entries'], extra: $extra, legacy: ['data' => $found]);
    }

    public function principals(Request $request): JsonResponse
    {
        $principal = $this->principal($request);
        $query = $request->query('query');
        if (! is_string($query)) {
            $query = '';
        }

        $principals = $this->principalDirectory->search($principal['username'], $query);

        return ListResponse::json($principals, legacy: ['data' => $principals]);
    }

    public function storeInvite(Request $request, string $shareId): JsonResponse
    {
        $principal = $this->managingPrincipal($request, $shareId);

        return ResourceResponse::withLegacyData($this->invites->invite($principal['username'], $shareId, $this->body($request)), 201);
    }

    public function indexInvites(Request $request, string $shareId): JsonResponse
    {
        $principal = $this->managingPrincipal($request, $shareId);

        $invites = $this->invites->pending($principal['username'], $shareId);

        return ListResponse::json($invites, legacy: ['data' => $invites]);
    }

    public function resendInvite(Request $request, string $shareId, string $inviteId): JsonResponse
    {
        $principal = $this->managingPrincipal($request, $shareId);

        return ResourceResponse::withLegacyData($this->invites->resend($principal['username'], $shareId, $inviteId));
    }

    public function destroyInvite(Request $request, string $shareId, string $inviteId): JsonResponse
    {
        $principal = $this->managingPrincipal($request, $shareId);
        $this->shares->revokeInvite($principal['username'], $shareId, $inviteId);

        return ResourceResponse::withLegacyData(['deleted' => true], legacy: 'Deleted');
    }

    /**
     * @return array<string, mixed>
     */
    private function body(Request $request): array
    {
        $payload = $request->json()->all();

        return $payload;
    }

    /**
     * Only the owner manages a share. A sharee of it is forbidden; anyone else gets the
     * service's 404, the same as for an unknown share.
     *
     * @return array{username: string, role: string}
     */
    private function managingPrincipal(Request $request, string $shareId): array
    {
        $principal = $this->principal($request);
        if ($this->sharees->isShareeOf($principal['username'], $shareId)) {
            throw new ApiHttpException(403, 'Only the share owner can manage this share.', 'forbidden');
        }

        return $principal;
    }

    /**
     * @return array{username: string, role: string}
     */
    private function principal(Request $request): array
    {
        /** @var array{username: string, role: string} $principal */
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        return $principal;
    }
}
