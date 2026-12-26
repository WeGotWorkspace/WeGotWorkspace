<?php

declare(strict_types=1);

namespace App\Http\Support;

use Illuminate\Http\JsonResponse;

/**
 * The answer to a calendar, task or contact import: 201 when anything was
 * imported. When nothing was, 400 with the shared error body (`error`,
 * `code`) over the same `list` and per-item `errors`, so a client can show
 * one sentence or each reason (#3120).
 */
final class ImportResponse
{
    public const NOTHING_IMPORTED = 'nothing_imported';

    /**
     * @param  array{list: list<mixed>, errors: list<array<string, mixed>>}  $result
     */
    public static function json(array $result): JsonResponse
    {
        if ($result['list'] !== []) {
            return new JsonResponse($result, 201);
        }
        $reason = $result['errors'][0]['message'] ?? null;

        return ApiProblem::response(
            400,
            is_string($reason) && $reason !== '' ? 'Nothing was imported: '.$reason : 'Nothing was imported.',
            self::NOTHING_IMPORTED,
            $result,
        );
    }
}
