<?php

declare(strict_types=1);

namespace App\Services\Federation\Host;

use App\Exceptions\ApiHttpException;
use App\Models\FederatedIdentity;
use App\Models\FederationInvite;
use App\Models\Partner;
use App\Services\Auth\UserSessionRevoker;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;

/**
 * The host admin's list of trusted home workspaces (Epic #2569). Add by workspace address,
 * approve, suspend, remove. A partner that is not `approved` is never used for sign-in.
 *
 * Suspending ends nothing for good: identities become `suspended` and come back on approve.
 * Removing is final: identities become `ended`, open invitations are revoked, and the same
 * address can later be added again as a new partner. Both revoke every session of the people
 * affected. The approve call must repeat the issuer the admin was shown, so nothing is trusted
 * blind.
 */
final class PartnerService
{
    private const SECRET_MAX_BYTES = 1024;

    public function __construct(
        private readonly PartnerDiscovery $discovery,
        private readonly PartnerDiscoveryValidator $validator,
        private readonly UserSessionRevoker $sessions,
    ) {}

    /**
     * @return Collection<int, Partner>
     */
    public function list(): Collection
    {
        return Partner::query()->where('status', '!=', Partner::REMOVED)->orderBy('id')->get();
    }

    public function find(int $id): Partner
    {
        $partner = Partner::query()->where('id', $id)->where('status', '!=', Partner::REMOVED)->first();
        if ($partner === null) {
            throw new ApiHttpException(404, 'Workspace not found.', 'not_found');
        }

        return $partner;
    }

    /**
     * Fetches the discovery document once and stores the partner as `pending`.
     */
    public function add(string $rawAddress, string $registration, ?string $clientId, ?string $clientSecret, string $actor): Partner
    {
        $address = WorkspaceAddress::normalize($rawAddress);
        if ($address === null) {
            throw new ApiHttpException(400, 'Enter the address of a workspace, such as https://work.example.', 'invalid_workspace_address');
        }
        $this->assertRegistration($registration, $clientId, $clientSecret);

        if (Partner::query()->where('live_address', $address)->exists()) {
            throw new ApiHttpException(409, 'That workspace is already in the list.', 'partner_exists');
        }

        try {
            $document = $this->validator->validate($address, $this->discovery->fetch($address));
        } catch (PartnerDiscoveryException $e) {
            throw $this->discoveryRefusal($e);
        }

        $partner = new Partner([
            'address' => $address,
            'live_address' => $address,
            'issuer' => $document['issuer'],
            'status' => Partner::PENDING,
            'registration' => $registration,
            'client_id' => $registration === Partner::REGISTRATION_MANUAL ? $clientId : null,
            'discovery' => (string) json_encode($document, JSON_UNESCAPED_SLASHES),
            'created_by' => $actor,
        ]);
        if ($registration === Partner::REGISTRATION_MANUAL) {
            $partner->setClientSecret($clientSecret);
        }

        try {
            $partner->save();
        } catch (UniqueConstraintViolationException) {
            throw new ApiHttpException(409, 'That workspace is already in the list.', 'partner_exists');
        }

        return $partner;
    }

    /**
     * Pending → approved, or suspended → approved (the identities that were suspended with it
     * come back). `$issuer` is the value the admin was shown and must match exactly.
     */
    public function approve(int $id, string $issuer, string $actor): Partner
    {
        $partner = $this->find($id);
        if (! hash_equals($partner->issuer, $issuer)) {
            throw new ApiHttpException(409, 'The issuer does not match the one shown for this workspace.', 'issuer_mismatch');
        }
        if ($partner->isApproved()) {
            return $partner;
        }

        DB::connection('wgw')->transaction(function () use ($partner, $actor): void {
            $partner->forceFill([
                'status' => Partner::APPROVED,
                'approved_by' => $actor,
                'approved_at' => now(),
                'suspended_at' => null,
            ])->save();
            FederatedIdentity::query()
                ->where('partner_id', $partner->id)
                ->where('state', FederatedIdentity::SUSPENDED)
                ->update(['state' => FederatedIdentity::ACTIVE, 'updated_at' => now()]);
        });

        return $partner->refresh();
    }

    /** Approved → suspended. Reversible with {@see approve()}. */
    public function suspend(int $id): Partner
    {
        $partner = $this->find($id);
        if ($partner->status !== Partner::APPROVED) {
            throw new ApiHttpException(409, 'Only an approved workspace can be suspended.', 'not_approved');
        }

        $usernames = [];
        DB::connection('wgw')->transaction(function () use ($partner, &$usernames): void {
            $partner->forceFill(['status' => Partner::SUSPENDED, 'suspended_at' => now()])->save();
            $active = FederatedIdentity::query()
                ->where('partner_id', $partner->id)
                ->where('state', FederatedIdentity::ACTIVE);
            $usernames = array_values($active->pluck('username')->map(strval(...))->all());
            $active->update(['state' => FederatedIdentity::SUSPENDED, 'updated_at' => now()]);
        });
        $this->revoke($usernames);

        return $partner->refresh();
    }

    /** Final: identities end, open invitations are revoked, the address can be added again. */
    public function remove(int $id): void
    {
        $partner = $this->find($id);

        $usernames = [];
        DB::connection('wgw')->transaction(function () use ($partner, &$usernames): void {
            $partner->forceFill([
                'status' => Partner::REMOVED,
                'live_address' => null,
                'removed_at' => now(),
            ])->save();
            $live = FederatedIdentity::query()
                ->where('partner_id', $partner->id)
                ->whereIn('state', [FederatedIdentity::ACTIVE, FederatedIdentity::SUSPENDED, FederatedIdentity::INVITED]);
            $usernames = array_values($live->pluck('username')->map(strval(...))->all());
            $live->update(['state' => FederatedIdentity::ENDED, 'home_refresh_token' => null, 'updated_at' => now()]);
            FederationInvite::query()
                ->where('partner_id', $partner->id)
                ->where('state', FederationInvite::PENDING)
                ->update(['state' => FederationInvite::REVOKED, 'pending_username' => null, 'revoked_at' => now()]);
        });
        $this->revoke($usernames);
    }

    /**
     * @param  list<string>  $usernames
     */
    private function revoke(array $usernames): void
    {
        foreach ($usernames as $username) {
            $this->sessions->revokeAll($username);
        }
    }

    private function assertRegistration(string $registration, ?string $clientId, ?string $clientSecret): void
    {
        if ($registration === Partner::REGISTRATION_METADATA) {
            if ($clientId !== null || $clientSecret !== null) {
                throw new ApiHttpException(400, 'A client id and secret are only for a manually registered workspace.', 'invalid_registration');
            }

            return;
        }
        if ($registration !== Partner::REGISTRATION_MANUAL) {
            throw new ApiHttpException(400, 'Unknown registration type.', 'invalid_registration');
        }
        if ($clientId === null || $clientId === '' || strlen($clientId) > 255 || preg_match('/[\x00-\x20\x7f]/', $clientId) === 1) {
            throw new ApiHttpException(400, 'Enter the client id the other workspace issued.', 'invalid_registration');
        }
        if ($clientSecret !== null && strlen($clientSecret) > self::SECRET_MAX_BYTES) {
            throw new ApiHttpException(400, 'The client secret is too long.', 'invalid_registration');
        }
    }

    private function discoveryRefusal(PartnerDiscoveryException $e): ApiHttpException
    {
        return match ($e->reason) {
            PartnerDiscoveryException::PRIVATE_OR_UNRESOLVABLE => new ApiHttpException(
                422,
                'That address cannot be reached from the internet. A workspace on a private network cannot be added.',
                'workspace_private_address',
            ),
            PartnerDiscoveryException::INVALID => new ApiHttpException(
                422,
                'That address answered, but it is not a workspace that can sign people in.',
                'workspace_not_supported',
            ),
            default => new ApiHttpException(
                422,
                'Could not reach that workspace. Check the address and try again.',
                'workspace_unreachable',
            ),
        };
    }
}
