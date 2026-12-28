<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Files;

use App\Exceptions\ApiHttpException;
use App\Http\Middleware\VersionCheckpointBodyLimit;
use App\Http\Support\ApiProblem;
use App\Http\Support\ListResponse;
use App\Http\Support\ResourceResponse;
use App\Services\Collab\CollabActorResolver;
use App\Services\Versions\CheckpointBatch;
use App\Services\Versions\CheckpointRebase;
use App\Services\Versions\VersionAccess;
use App\Services\Versions\VersionCheckpoints;
use App\Services\Versions\VersionHistory;
use App\Services\Versions\VersionPresenter;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;

/**
 * Version history routes under /files/versions (Epic #2399, spec § API).
 * Shapes: openapi/openapi.json and openapi/schemas/versions/file-versions.json.
 *
 * Every route needs edit access to the document and a principal that is not
 * a guest ({@see VersionAccess}); anyone else gets 404.
 */
final class FileVersionsController
{
    private const NODE_ID = '/^fn-[0-9a-f]{32}$/';

    public function __construct(
        private readonly CollabActorResolver $actors,
        private readonly VersionAccess $access,
        private readonly VersionHistory $history,
        private readonly VersionCheckpoints $checkpoints,
        private readonly VersionPresenter $presenter,
    ) {}

    public function index(Request $request): JsonResponse
    {
        $nodeId = $this->nodeIdFrom($request->query('nodeId'));
        $limit = $request->query('limit');
        if ($limit !== null && (! is_string($limit) || preg_match('/^[1-9][0-9]{0,5}$/', $limit) !== 1)) {
            throw new ApiHttpException(400, 'limit must be a positive integer.', 'bad_request');
        }
        // before: the old name of cursor, accepted one release (#3141).
        $before = $request->query('cursor', $request->query('before'));
        if ($before !== null && (! is_string($before) || $before === '')) {
            throw new ApiHttpException(400, 'cursor is not a cursor from this list.', 'bad_request');
        }
        $node = $this->access->nodeFor($nodeId, $this->actors->requirePrincipal($request));
        $page = $this->history->page($node, $before, min((int) ($limit ?? VersionHistory::PAGE_DEFAULT), VersionHistory::PAGE_MAX));

        $versions = $this->presenter->many($page['versions']);

        return ListResponse::json(
            $versions,
            extra: ['nextCursor' => $page['nextBefore'], 'nextBefore' => $page['nextBefore']],
            legacy: ['data' => ['versions' => $versions, 'nextBefore' => $page['nextBefore']]],
        );
    }

    public function store(Request $request): JsonResponse
    {
        $body = $this->jsonObject($request, ['nodeId', 'name']);
        $name = CheckpointBatch::name($body['name'] ?? null);
        if ($name === null) {
            throw new ApiHttpException(400, 'name is required.', 'bad_request');
        }
        $node = $this->access->nodeFor($this->nodeIdFrom($body['nodeId'] ?? null), $this->actors->requirePrincipal($request));

        return ResourceResponse::withLegacyData($this->presenter->one($this->history->name($node, $name)), 201);
    }

    public function update(Request $request, string $versionId): JsonResponse
    {
        $body = $this->jsonObject($request, ['name']);
        if (! array_key_exists('name', $body)) {
            throw new ApiHttpException(400, 'name is required.', 'bad_request');
        }
        $name = CheckpointBatch::name($body['name']);
        [$version] = $this->access->versionFor($versionId, $this->actors->requirePrincipal($request));

        return ResourceResponse::withLegacyData($this->presenter->one($this->history->rename($version, $name)));
    }

    public function content(Request $request, string $versionId): Response
    {
        [$version, $node] = $this->access->versionFor($versionId, $this->actors->requirePrincipal($request));
        $text = $this->history->text($version, $node);
        $etag = '"'.hash('sha256', $text).'"';
        $headers = ['ETag' => $etag, 'Cache-Control' => 'private, no-cache'];
        $match = $request->headers->get('If-None-Match');
        if (is_string($match) && in_array($etag, array_map('trim', explode(',', $match)), true)) {
            return response('', 304, $headers);
        }

        return response($text, 200, ['Content-Type' => 'text/plain; charset=utf-8', ...$headers]);
    }

    public function restore(Request $request, string $versionId): JsonResponse
    {
        $principal = $this->actors->requirePrincipal($request);
        [$version, $node] = $this->access->versionFor($versionId, $principal);
        $result = $this->history->restore($version, $node, $principal['username']);

        return ResourceResponse::withLegacyData([
            'restored' => $this->presenter->one($result['restored']),
            'beforeRestoreVersionId' => $result['beforeRestoreVersionId'],
        ]);
    }

    public function storeCheckpoints(Request $request): JsonResponse
    {
        $principal = $this->actors->requirePrincipal($request);
        $batch = CheckpointBatch::parse((string) $request->attributes->get(VersionCheckpointBodyLimit::BODY_ATTRIBUTE, ''));
        $node = $this->access->nodeFor($batch->nodeId, $principal);
        try {
            $ids = $this->checkpoints->upload($node, $principal['username'], $batch);
        } catch (CheckpointRebase $e) {
            return ApiProblem::json($e->body(), 409);
        }

        return ResourceResponse::withLegacyData(['versionIds' => $ids]);
    }

    private function nodeIdFrom(mixed $nodeId): string
    {
        if (! is_string($nodeId) || preg_match(self::NODE_ID, $nodeId) !== 1) {
            throw new ApiHttpException(400, 'nodeId is malformed.', 'bad_request');
        }

        return $nodeId;
    }

    /**
     * @param  list<string>  $allowed
     * @return array<string, mixed>
     */
    private function jsonObject(Request $request, array $allowed): array
    {
        $body = $request->isJson() ? json_decode($request->getContent(), true, 16) : null;
        if (! is_array($body) || ($body !== [] && array_is_list($body)) || array_diff(array_keys($body), $allowed) !== []) {
            throw new ApiHttpException(400, 'The body is not a '.implode(', ', $allowed).' object.', 'bad_request');
        }

        return $body;
    }
}
