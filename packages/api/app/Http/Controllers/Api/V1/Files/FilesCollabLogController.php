<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Files;

use App\Exceptions\ApiHttpException;
use App\Http\Support\CollabLogHttp;
use App\Services\Collab\DocCollabDocumentService;
use App\Services\Collab\Log\DocCollabLog;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * The Docs and Sheets collab log (#2446): `GET files/collaboration?format=yjs-log`
 * and a `PUT files/collaboration` that names its epoch reach here from
 * {@see FilesController}; appends and archive reads have their own routes.
 */
final class FilesCollabLogController
{
    public function __construct(private readonly DocCollabLog $log) {}

    public function load(Request $request): Response
    {
        return CollabLogHttp::run(function () use ($request): Response {
            $loaded = $this->log->load($request, $this->path($request));

            return CollabLogHttp::frame($request, $loaded['body'], $loaded['etag'], $loaded['externalWrite'], $loaded['versionHeaders']);
        });
    }

    public function append(Request $request): JsonResponse
    {
        return CollabLogHttp::run(function () use ($request): JsonResponse {
            $path = $this->path($request);
            CollabLogHttp::assertDeclaredLength($request, CollabLogHttp::maxAppendParts(), 'collab_update_too_large');
            $result = $this->log->append($request, $path, $request->getContent());

            return response()->json($result, 201)->header('ETag', (string) $result['etag']);
        });
    }

    public function fold(Request $request): JsonResponse
    {
        return CollabLogHttp::run(function () use ($request): JsonResponse {
            $path = $this->path($request);
            CollabLogHttp::assertDeclaredLength($request, DocCollabDocumentService::MAX_SHEET_BASE_BYTES + 8_388_608, 'collab_base_too_large');
            $result = $this->log->fold($request, $path, $request->getContent());

            return response()->json($result)->header('ETag', (string) $result['etag']);
        });
    }

    public function archive(Request $request): Response
    {
        return CollabLogHttp::run(fn (): Response => CollabLogHttp::archive(
            $this->log->archive($request, $this->path($request), CollabLogHttp::epochQuery($request)),
        ));
    }

    private function path(Request $request): string
    {
        $path = $request->query('path');
        if (! is_string($path) || trim($path) === '') {
            throw new ApiHttpException(400, 'Missing path query parameter.', 'bad_request');
        }
        $request->query->set('room', $path);

        return $path;
    }
}
