<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Search;

use App\Exceptions\ApiHttpException;
use App\Http\Middleware\AuthenticateWgwApi;
use App\Http\Requests\Api\V1\UnifiedSearchRequest;
use App\Http\Support\ListResponse;
use App\Http\Support\OffsetCursor;
use App\Services\Search\UnifiedSearchService;
use Illuminate\Http\JsonResponse;

final class UnifiedSearchController
{
    public function __construct(private UnifiedSearchService $search) {}

    public function __invoke(UnifiedSearchRequest $request): JsonResponse
    {
        $validated = $request->validated();
        /** @var array{username: string, role: string} $principal */
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        try {
            $sources = isset($validated['sources']) && is_array($validated['sources'])
                ? array_values(array_filter($validated['sources'], 'is_string'))
                : [];
            $categories = isset($validated['categories']) && is_array($validated['categories'])
                ? array_values(array_filter($validated['categories'], 'is_string'))
                : [];
            $extensions = isset($validated['extensions']) && is_array($validated['extensions'])
                ? array_values(array_filter($validated['extensions'], 'is_string'))
                : [];

            $found = $this->search->search(
                (string) $principal['username'],
                isset($validated['q']) ? (string) $validated['q'] : '',
                isset($validated['limit']) ? (int) $validated['limit'] : 25,
                $sources,
                [
                    'categories' => $categories,
                    'extensions' => $extensions,
                    'modified_from' => isset($validated['modifiedFrom']) ? (string) $validated['modifiedFrom'] : null,
                    'modified_to' => isset($validated['modifiedTo']) ? (string) $validated['modifiedTo'] : null,
                    'path_prefix' => isset($validated['pathPrefix']) ? (string) $validated['pathPrefix'] : null,
                ],
                isset($validated['cursor']) ? OffsetCursor::decode($validated['cursor']) : 0
            );
            // metadata is a map: an empty one goes out as {} (#3120).
            $found['results'] = array_map(
                static fn (array $result): array => ($result['metadata'] ?? null) === [] ? ['metadata' => new \stdClass] + $result : $result,
                $found['results'],
            );

            return ListResponse::json($found['results'], extra: [
                'query' => $found['query'],
                'limit' => $found['limit'],
                'sources' => $found['sources'],
                'filters' => $found['filters'],
                'nextCursor' => $found['hasMore']
                    ? OffsetCursor::encode((int) $found['offset'] + count($found['results']))
                    : null,
            ]);
        } catch (\InvalidArgumentException $e) {
            throw new ApiHttpException(400, $e->getMessage(), 'bad_request');
        }
    }
}
