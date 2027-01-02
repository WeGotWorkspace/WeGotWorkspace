<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Models\Partner;
use App\Services\Federation\Host\PartnerService;

/**
 * FederationPartner (#3232): the other workspaces this one trusts to sign their people in, by
 * id. A removed workspace is gone. The client secret is never returned, only whether one is
 * stored.
 */
final class FederationPartnerType implements FederationType
{
    public function __construct(private readonly PartnerService $partners) {}

    public function name(): string
    {
        return 'FederationPartner';
    }

    public function records(): array
    {
        return array_values($this->partners->list()->map(self::record(...))->all());
    }

    public function filterConditions(): array
    {
        return [];
    }

    public function idSetProperties(): array
    {
        return [];
    }

    /** @return array<string, mixed> */
    public static function record(Partner $partner): array
    {
        return [
            'id' => (string) $partner->id,
            'address' => $partner->address,
            'issuer' => $partner->issuer,
            'status' => $partner->status,
            'registration' => $partner->registration,
            'clientId' => $partner->client_id,
            'hasClientSecret' => $partner->client_secret_encrypted !== null && $partner->client_secret_encrypted !== '',
            'createdBy' => $partner->created_by,
            'createdAt' => $partner->created_at?->toIso8601String(),
            'approvedAt' => $partner->approved_at?->toIso8601String(),
            'suspendedAt' => $partner->suspended_at?->toIso8601String(),
        ];
    }
}
