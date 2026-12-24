<?php

declare(strict_types=1);

namespace App\Http\Resources\Api\V1;

use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

/**
 * Payload: array{username: string, role: string, origin: string|null, projectCollaborator: bool, mfa: array{enabled: bool, recoveryCodesRemaining: int}}.
 */
final class PrincipalResource extends JsonResource
{
    /**
     * @return array<string, mixed>
     */
    public function toArray(Request $request): array
    {
        return [
            'username' => $this->resource['username'],
            'role' => $this->resource['role'],
            'origin' => $this->resource['origin'],
            'projectCollaborator' => (bool) ($this->resource['projectCollaborator'] ?? false),
            'mfa' => $this->resource['mfa'],
        ];
    }
}
