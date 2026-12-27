<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Admin\Federation;

use App\Http\Middleware\AuthenticateWgwApi;
use App\Http\Requests\Api\V1\Federation\InvitationCreateRequest;
use App\Http\Requests\Api\V1\Federation\InvitationTeamsRequest;
use App\Models\FederationInvite;
use App\Services\Federation\Host\FederatedIdentities;
use App\Services\Federation\Host\FederationInvites;
use App\Services\Federation\Host\PartnerService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;

/**
 * Host admin: invitations for people at a partner (Epic #2569, chunk C). The link is returned
 * once, at creation or reissue, and cannot be read again: only its hash is stored (Q7: the admin
 * copies it and passes it on).
 */
final class InvitationsController
{
    public function __construct(
        private readonly PartnerService $partners,
        private readonly FederationInvites $invites,
        private readonly FederatedIdentities $people,
    ) {}

    public function store(InvitationCreateRequest $request, string $partner): JsonResponse
    {
        $found = $this->partners->find((int) $partner);
        $created = $this->invites->create($found, (string) $request->validated()['username'], $request->teams(), $this->actor($request));

        return response()->json($this->payload($created), 201);
    }

    public function update(InvitationTeamsRequest $request, string $invitation): JsonResponse
    {
        $invite = $this->invites->updateTeams((int) $invitation, $request->teams());

        return response()->json($this->people->inviteRow($this->partners->find($invite->partner_id), $invite));
    }

    public function reissue(string $invitation): JsonResponse
    {
        return response()->json($this->payload($this->invites->reissue((int) $invitation)));
    }

    public function destroy(string $invitation): Response
    {
        $this->invites->revoke((int) $invitation);

        return response()->noContent();
    }

    /**
     * @param  array{invite: FederationInvite, token: string}  $created
     * @return array<string, mixed>
     */
    private function payload(array $created): array
    {
        $invite = $created['invite'];

        return $this->people->inviteRow($this->partners->find($invite->partner_id), $invite) + [
            'token' => $created['token'],
            'link' => FederationInvites::linkFor($created['token']),
        ];
    }

    private function actor(Request $request): string
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        return is_array($principal) ? (string) $principal['username'] : '';
    }
}
