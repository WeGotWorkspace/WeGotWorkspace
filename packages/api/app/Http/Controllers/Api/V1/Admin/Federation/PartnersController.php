<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Admin\Federation;

use App\Http\Middleware\AuthenticateWgwApi;
use App\Http\Requests\Api\V1\Federation\PartnerApproveRequest;
use App\Http\Requests\Api\V1\Federation\PartnerCreateRequest;
use App\Http\Resources\Api\V1\Federation\PartnerResource;
use App\Http\Support\ListResponse;
use App\Models\Partner;
use App\Services\Federation\Host\FederatedIdentities;
use App\Services\Federation\Host\FederationAdminLimits;
use App\Services\Federation\Host\PartnerService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;

/**
 * Host admin: the home workspaces this one trusts (Epic #2569, chunk C). Org admin only.
 */
final class PartnersController
{
    public function __construct(
        private readonly PartnerService $partners,
        private readonly FederatedIdentities $people,
    ) {}

    public function index(): JsonResponse
    {
        $partners = PartnerResource::collection($this->partners->list())->resolve();

        return ListResponse::json($partners, legacy: ['partners' => $partners]);
    }

    public function store(PartnerCreateRequest $request): JsonResponse
    {
        $actor = $this->actor($request);
        FederationAdminLimits::consumePartnerAdd($actor);
        $data = $request->validated();

        $partner = $this->partners->add(
            (string) $data['address'],
            (string) ($data['registration'] ?? Partner::REGISTRATION_METADATA),
            isset($data['clientId']) ? (string) $data['clientId'] : null,
            isset($data['clientSecret']) ? (string) $data['clientSecret'] : null,
            $actor,
        );

        return response()->json((new PartnerResource($partner))->resolve(), 201);
    }

    public function approve(PartnerApproveRequest $request, string $partner): JsonResponse
    {
        $approved = $this->partners->approve((int) $partner, (string) $request->validated()['issuer'], $this->actor($request));

        return response()->json((new PartnerResource($approved))->resolve());
    }

    public function suspend(string $partner): JsonResponse
    {
        return response()->json((new PartnerResource($this->partners->suspend((int) $partner)))->resolve());
    }

    public function destroy(string $partner): Response
    {
        $this->partners->remove((int) $partner);

        return response()->noContent();
    }

    /** The people of one workspace: who came in, and who was invited and has not yet. */
    public function people(string $partner): JsonResponse
    {
        $people = $this->people->peopleOf($this->partners->find((int) $partner));

        return ListResponse::json($people, legacy: ['people' => $people]);
    }

    private function actor(Request $request): string
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        return is_array($principal) ? (string) $principal['username'] : '';
    }
}
