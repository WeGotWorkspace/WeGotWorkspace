<?php

declare(strict_types=1);

namespace App\Http\Resources\Api\V1;

use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

/**
 * Payload: array<string, mixed>.
 */
final class NotificationResource extends JsonResource
{
    /**
     * @return array<string, mixed>
     */
    public function toArray(Request $request): array
    {
        return [
            'id' => $this->resource['id'],
            'eventId' => $this->resource['eventId'],
            'domain' => $this->resource['domain'],
            'action' => $this->resource['action'],
            'data' => $this->resource['data'] ?? null,
            'title' => $this->resource['title'],
            'body' => $this->resource['body'] ?? null,
            'navigate' => $this->resource['navigate'],
            'tag' => $this->resource['tag'] ?? null,
            'projectId' => $this->resource['projectId'] ?? null,
            'groupSlug' => $this->resource['groupSlug'] ?? null,
            'readAt' => $this->resource['readAt'] ?? null,
            'createdAt' => $this->resource['createdAt'] ?? null,
        ];
    }
}
