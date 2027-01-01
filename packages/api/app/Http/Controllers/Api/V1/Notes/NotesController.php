<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Notes;

use App\Exceptions\ApiHttpException;
use App\Http\Middleware\AuthenticateWgwApi;
use App\Http\Requests\Api\V1\NoteCollaborativePutRequest;
use App\Http\Requests\Api\V1\NoteCreateRequest;
use App\Http\Requests\Api\V1\NotePatchRequest;
use App\Http\Support\CollabLogHttp;
use App\Http\Support\CollabStateResponse;
use App\Http\Support\JmapResourceResponse;
use App\Services\Collab\CollabExternalWrite;
use App\Services\Collab\Log\CollabTextLog;
use App\Services\Collab\Log\CollabUpdateLog;
use App\Services\Notes\NoteArchivedField;
use App\Services\Notes\NoteCollaborativeWrite;
use App\Services\Notes\NoteRepository;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Str;
use Symfony\Component\HttpFoundation\Response;

final class NotesController
{
    /** When the JSON `number[]` state body became deprecated (#2446): Unix seconds, sent as an RFC 9745 structured Date. */
    public const YJS_JSON_BODY_DEPRECATED_AT = 1798243200;

    public function __construct(
        private readonly NoteRepository $notes,
        private readonly NoteCollaborativeWrite $collaboration,
    ) {}

    public function index(Request $request): JsonResponse
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        $notebookId = $request->query('notebookId');
        $starred = $request->query('starred');

        return response()->json($this->notes->list(
            $principal['username'],
            is_string($notebookId) ? $notebookId : null,
            filter_var($starred, FILTER_VALIDATE_BOOL, FILTER_NULL_ON_FAILURE),
            NoteArchivedField::listFilter($this->archivedFilter($request)),
        ));
    }

    /** `?archived=` as a boolean; absent is no filter, anything else is a 400. */
    private function archivedFilter(Request $request): ?bool
    {
        if (! $request->has('archived')) {
            return null;
        }
        $archived = filter_var($request->query('archived'), FILTER_VALIDATE_BOOL, FILTER_NULL_ON_FAILURE);
        if (! is_bool($archived)) {
            throw new ApiHttpException(400, 'archived must be true or false.', 'bad_request');
        }

        return $archived;
    }

    public function show(Request $request, string $noteId): Response
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        if ($request->query('format') === 'yjs_log') {
            return CollabLogHttp::run(function () use ($request, $principal, $noteId): Response {
                $loaded = $this->collaboration->logLoad($principal['username'], $noteId);

                return CollabLogHttp::frame($request, $loaded['body'], $loaded['etag'], $loaded['externalWrite'], CollabLogHttp::stateContentTagHeader($loaded['stateContentTag']));
            });
        }
        if ($request->query('format') === 'yjs') {
            $this->collaboration->assertLegacyClientAllowed($principal['username'], $noteId);

            return $this->yjsState($request, $principal['username'], $noteId);
        }

        return JmapResourceResponse::json($this->notes->show($principal['username'], $noteId));
    }

    public function store(NoteCreateRequest $request): JsonResponse
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        $payload = $request->validated();
        $uid = is_string($payload['uid'] ?? null) && Str::isUuid($payload['uid']) ? $payload['uid'] : null;
        $notebookId = is_string($payload['notebookId'] ?? null) ? $payload['notebookId'] : '';

        // A client-chosen UID makes the create idempotent: a retry gets the
        // note it already made (200) instead of a second one.
        $existing = $uid !== null ? $this->notes->existingCreateForRetry($principal['username'], $uid, $notebookId) : null;
        if ($existing !== null) {
            return JmapResourceResponse::json($existing, 200);
        }

        try {
            return JmapResourceResponse::json($this->notes->create($principal['username'], $payload), 201);
        } catch (ApiHttpException $exception) {
            // Two retries raced: the loser still gets the note the winner made.
            $existing = $uid !== null && $exception->errorCode() === 'alreadyExists'
                ? $this->notes->existingCreateForRetry($principal['username'], $uid, $notebookId)
                : null;
            if ($existing === null) {
                throw $exception;
            }

            return JmapResourceResponse::json($existing, 200);
        }
    }

    /**
     * A client that names its epoch (#2446) folds or compacts; without it,
     * today's full save. The framed body differs, so the form request is
     * resolved only for the full save.
     */
    public function putCollaboration(Request $http, string $noteId): Response
    {
        if (CollabLogHttp::isLogClient($http)) {
            return $this->logWrite($http, $noteId, true);
        }
        $request = app(NoteCollaborativePutRequest::class);
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        $this->collaboration->assertLegacyClientAllowed($principal['username'], $noteId);
        $validated = $request->validated();
        $body = [
            'markdown' => $validated['markdown'],
            'yjs' => $request->yjsBytes(),
        ];
        if (array_key_exists('title', $validated)) {
            $body['title'] = $validated['title'];
        }

        $etag = $this->collaboration->put(
            $principal['username'],
            $noteId,
            $body,
            $this->header($request, 'If-Match'),
            $this->header($request, 'If-None-Match'),
            $this->header($request, CollabExternalWrite::HEADER),
        );

        return response()->noContent()->header('ETag', $etag);
    }

    public function patch(NotePatchRequest $request, string $noteId): JsonResponse
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        $patch = $request->validated();
        $yjs = $request->attributes->get(NotePatchRequest::YJS_BYTES);
        if (is_string($yjs)) {
            $this->collaboration->assertLegacyClientAllowed($principal['username'], $noteId);
            $patch['yjs'] = $yjs;
        }

        $response = JmapResourceResponse::json(
            $this->notes->patch(
                $principal['username'],
                $noteId,
                $patch,
                $this->header($request, 'If-Match'),
                $this->header($request, 'If-Unmodified-Since'),
            )
        );

        // #2446: the JSON `number[]` state body is deprecated for the framed body; accepted one more release.
        if (is_string($yjs)) {
            $response->headers->set('Deprecation', '@'.self::YJS_JSON_BODY_DEPRECATED_AT);
        }

        return $response;
    }

    public function destroy(Request $request, string $noteId): Response
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        $this->notes->delete(
            $principal['username'],
            $noteId,
            $this->header($request, 'If-Match'),
            $this->header($request, 'If-Unmodified-Since'),
            // Match Note/set destroy: If-Match is optional. Field updates still require it.
            requirePrecondition: false,
        );

        return response()->noContent();
    }

    public function star(Request $request, string $noteId): Response
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        $this->notes->star($principal['username'], $noteId);

        return response()->noContent();
    }

    public function unstar(Request $request, string $noteId): Response
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        $this->notes->unstar($principal['username'], $noteId);

        return response()->noContent();
    }

    public function changes(Request $request): JsonResponse
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        $notebookId = $request->query('notebookId');
        if (! is_string($notebookId) || trim($notebookId) === '') {
            throw new ApiHttpException(400, 'notebookId is required.', 'bad_request');
        }
        $since = $request->query('since');

        return response()->json($this->notes->changes(
            $principal['username'],
            $notebookId,
            is_string($since) ? $since : null,
        ));
    }

    /** #2446: append one Yjs update to the note's log. */
    public function appendUpdate(Request $request, string $noteId): JsonResponse
    {
        return $this->logWrite($request, $noteId, false);
    }

    /** #2446: an archived epoch of the note's state. */
    public function archive(Request $request, string $noteId): Response
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        return CollabLogHttp::run(fn (): Response => CollabLogHttp::archive(
            $this->collaboration->logArchive($principal['username'], $noteId, CollabLogHttp::epochQuery($request)),
        ));
    }

    private function logWrite(Request $request, string $noteId, bool $fold): JsonResponse
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        return CollabLogHttp::run(function () use ($request, $principal, $noteId, $fold): JsonResponse {
            CollabLogHttp::assertDeclaredLength(
                $request,
                ($fold ? CollabTextLog::MAX_BASE_BYTES : CollabUpdateLog::MAX_UPDATE_BYTES) + CollabTextLog::MAX_TEXT_BYTES,
                $fold ? 'collab_base_too_large' : 'collab_update_too_large',
            );
            $frame = $fold ? CollabTextLog::parseFold($request->getContent()) : CollabTextLog::parseAppend($request->getContent());
            $result = $this->collaboration->logWrite(
                $principal['username'],
                $noteId,
                $frame,
                $fold,
                $this->header($request, 'If-Match'),
                $this->header($request, 'If-None-Match'),
                $this->header($request, CollabExternalWrite::HEADER),
            );

            return response()->json($result, $fold ? 200 : 201)->header('ETag', (string) $result['etag']);
        });
    }

    private function yjsState(Request $request, string $username, string $noteId): Response
    {
        return CollabStateResponse::make($request, $this->notes->yjsSnapshot($username, $noteId));
    }

    private function header(Request $request, string $name): ?string
    {
        $value = $request->header($name);

        return is_string($value) && $value !== '' ? $value : null;
    }
}
