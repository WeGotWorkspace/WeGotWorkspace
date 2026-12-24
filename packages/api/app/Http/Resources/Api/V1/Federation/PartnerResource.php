<?php

declare(strict_types=1);

namespace App\Http\Resources\Api\V1\Federation;

use App\Models\Partner;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

/**
 * @mixin Partner
 */
final class PartnerResource extends JsonResource
{
    /**
     * The client secret is never returned, only whether one is stored.
     *
     * @return array<string, mixed>
     */
    public function toArray(Request $request): array
    {
        return [
            'id' => $this->id,
            'address' => $this->address,
            'issuer' => $this->issuer,
            'status' => $this->status,
            'registration' => $this->registration,
            'clientId' => $this->client_id,
            'hasClientSecret' => $this->client_secret_encrypted !== null && $this->client_secret_encrypted !== '',
            'createdBy' => $this->created_by,
            'createdAt' => $this->created_at?->toIso8601String(),
            'approvedAt' => $this->approved_at?->toIso8601String(),
            'suspendedAt' => $this->suspended_at?->toIso8601String(),
        ];
    }
}
