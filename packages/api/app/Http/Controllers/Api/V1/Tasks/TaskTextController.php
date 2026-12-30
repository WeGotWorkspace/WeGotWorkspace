<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Tasks;

use App\Http\Middleware\AuthenticateWgwApi;
use App\Http\Requests\Api\V1\TaskTextPutRequest;
use App\Http\Support\CollabLogHttp;
use App\Http\Support\CollabStateResponse;
use App\Services\Collab\CollabExternalWrite;
use App\Services\Collab\Log\CollabTextLog;
use App\Services\Collab\Log\CollabUpdateLog;
use App\Services\Tasks\TaskTextCollaboration;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/** Live title and description of a task (#2208), mirroring the Notes collab routes. */
final class TaskTextController
{
    public function __construct(private readonly TaskTextCollaboration $text) {}

    public function show(Request $request, string $taskId): Response
    {
        /** @var array{username: string, role: string} $principal */
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        if ($request->query('format') === 'yjs_log') {
            return CollabLogHttp::run(function () use ($request, $principal, $taskId): Response {
                $loaded = $this->text->logLoad($principal['username'], $taskId);

                return CollabLogHttp::frame($request, $loaded['body'], $loaded['etag'], $loaded['externalWrite'], CollabLogHttp::stateContentTagHeader($loaded['stateContentTag']));
            });
        }
        if ($request->query('format') === 'yjs') {
            $this->text->assertLegacyClientAllowed($principal['username'], $taskId);

            return CollabStateResponse::make($request, $this->text->yjsSnapshot($principal['username'], $taskId));
        }

        $text = $this->text->text($principal['username'], $taskId);

        return response()->json([
            'title' => $text['title'],
            'description' => $text['description'],
            'room' => $text['room'],
            'objectEtag' => $text['objectEtag'],
        ])->header('ETag', $text['contentTag']);
    }

    /**
     * A client that names its epoch (#2446) folds or compacts; without it,
     * today's full save, whose form request is resolved only then.
     */
    public function update(Request $http, string $taskId): Response
    {
        if (CollabLogHttp::isLogClient($http)) {
            return $this->logWrite($http, $taskId, true);
        }
        $request = app(TaskTextPutRequest::class);
        /** @var array{username: string, role: string} $principal */
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        $etag = $this->text->put(
            $principal['username'],
            $taskId,
            $request->title(),
            $request->description(),
            $request->yjsBytes(),
            self::header($request, 'If-Match'),
            self::header($request, 'If-None-Match'),
            self::header($request, CollabExternalWrite::HEADER),
        );

        return response()->noContent()->header('ETag', $etag);
    }

    /** #2446: append one Yjs update to the task's log. */
    public function append(Request $request, string $taskId): JsonResponse
    {
        return $this->logWrite($request, $taskId, false);
    }

    /** #2446: an archived epoch of the task's text state. */
    public function archive(Request $request, string $taskId): Response
    {
        /** @var array{username: string, role: string} $principal */
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        return CollabLogHttp::run(fn (): Response => CollabLogHttp::archive(
            $this->text->logArchive($principal['username'], $taskId, CollabLogHttp::epochQuery($request)),
        ));
    }

    private function logWrite(Request $request, string $taskId, bool $fold): JsonResponse
    {
        /** @var array{username: string, role: string} $principal */
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        return CollabLogHttp::run(function () use ($request, $principal, $taskId, $fold): JsonResponse {
            CollabLogHttp::assertDeclaredLength(
                $request,
                ($fold ? CollabTextLog::MAX_BASE_BYTES : CollabUpdateLog::MAX_UPDATE_BYTES) + CollabTextLog::MAX_TEXT_BYTES,
                $fold ? 'collab_base_too_large' : 'collab_update_too_large',
            );
            $frame = $fold ? CollabTextLog::parseFold($request->getContent()) : CollabTextLog::parseAppend($request->getContent());
            $result = $this->text->logWrite(
                $principal['username'],
                $taskId,
                $frame,
                $fold,
                self::header($request, 'If-Match'),
                self::header($request, 'If-None-Match'),
                self::header($request, CollabExternalWrite::HEADER),
            );

            return response()->json($result, $fold ? 200 : 201)->header('ETag', (string) $result['etag']);
        });
    }

    private static function header(Request $request, string $name): ?string
    {
        $value = $request->header($name);

        return is_string($value) && $value !== '' ? $value : null;
    }
}
