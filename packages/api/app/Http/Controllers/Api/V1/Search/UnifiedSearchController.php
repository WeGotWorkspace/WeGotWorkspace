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
                    'modified_from' => isset($validated['modified_from']) ? (string) $validated['modified_from'] : null,
                    'modified_to' => isset($validated['modified_to']) ? (string) $validated['modified_to'] : null,
                    'path_prefix' => isset($validated['path_prefix']) ? (string) $validated['path_prefix'] : null,
                ],
                // offset: the old way to page, accepted one release (#3141).
                isset($validated['cursor']) ? OffsetCursor::decode($validated['cursor']) : (isset($validated['offset']) ? (int) $validated['offset'] : 0)
            );
            // metadata is a map: an empty one goes out as {} (#3120).
            $found['results'] = array_map(
                static fn (array $result): array => ($result['metadata'] ?? null) === [] ? ['metadata' => new \stdClass] + $result : $result,
                $found['results'],
            );
            $fields = $found;
            unset($fields['results']);
            $fields['nextCursor'] = ($found['hasMore'] ?? false) === true
                ? OffsetCursor::encode((int) $found['offset'] + count($found['results']))
                : null;

            return ListResponse::json($found['results'], extra: $fields, legacy: ['data' => $found]);
        } catch (\InvalidArgumentException $e) {
            throw new ApiHttpException(400, $e->getMessage(), 'bad_request');
        }
    }
}
