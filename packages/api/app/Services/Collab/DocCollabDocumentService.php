<?php

declare(strict_types=1);

namespace App\Services\Collab;

use App\Events\EventDispatch;
use App\Exceptions\RealtimeApiException;
use App\Services\Collab\Log\CollabLogIds;
use App\Services\Collab\Log\CollabLogProblem;
use App\Services\Collab\Log\CollabUpdateLog;
use App\Services\Drive\DriveShareAuthorizer;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Services\Versions\CollabVersionSave;
use App\Services\Versions\VersionHeaders;
use App\Services\Versions\VersionStore;
use App\Services\Versions\WriteActor;
use App\Services\Versions\WriteKind;
use App\Storage\StoragePaths;
use App\Storage\WgwStorage;
use App\Support\WgwSettings;
use Illuminate\Contracts\Cache\Lock;
use Illuminate\Contracts\Cache\LockTimeoutException;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;

/**
 * Text document + Yjs sidecar persistence on the drive files disk.
 *
 * Sidecar convention: /.{filename}.yjs next to the document (any allowed text extension).
 * Request/response body field is named `markdown` but holds UTF-8 bytes for all text formats.
 */
final class DocCollabDocumentService
{
    private const DEFAULT_MARKDOWN = '';

    private const MAX_MARKDOWN_BYTES = 2_097_152;

    /**
     * Hard stored-base caps (#2446): Docs 8 MiB, Sheets 16 MiB, bytes as
     * stored. They bound the sidecar written by a full save, a fold or a
     * compaction; appends have their own per-request cap.
     */
    public const MAX_BASE_BYTES = 8_388_608;

    /**
     * Sheets (Epic #2430, decision 11): a spreadsheet of ~250k cells. The client
     * gzips the sheet sidecar; the text cap is raised for the same size.
     */
    private const MAX_SHEET_TEXT_BYTES = 8_388_608;

    public const MAX_SHEET_BASE_BYTES = 16_777_216;

    /** Files the Sheets app saves through this endpoint (shape `ycsv`). */
    private const SHEET_EXTENSIONS = ['ycsv', 'csv'];

    public const DOCUMENT_LOCK_TTL_SECONDS = 120;

    private const DOCUMENT_LOCK_WAIT_SECONDS = 10;

    public function __construct(
        private CollabActorResolver $actors,
        private CollabRoomPolicy $rooms,
        private WgwStorage $storage,
        private StoragePaths $paths,
        private DriveShareAuthorizer $authorizer,
        private FileNodeIndexService $fileNodes,
        private DocYjsStateStore $states,
        private VersionStore $versions,
        private CollabVersionSave $versionSave,
        private CollabUpdateLog $log,
        private EventDispatch $eventDispatch = new EventDispatch([]),
    ) {}

    /**
     * One auth pass per request and room. Keyed by the Request object itself,
     * so a freed request's id can never hand its answer to the next caller.
     *
     * @var \WeakMap<Request, array<string, array{path: string, mayEditContent: bool}>>|null
     */
    private ?\WeakMap $readable = null;

    public function getMarkdown(Request $request, mixed $room): string
    {
        $virtual = $this->resolveReadablePath($request, $room);
        $key = $this->paths->virtualToStorageKey($virtual);
        $disk = $this->storage->files();
        if (! $disk->fileExists($key)) {
            return self::DEFAULT_MARKDOWN;
        }

        $contents = $disk->get($key);
        if (! is_string($contents) || $contents === '') {
            return self::DEFAULT_MARKDOWN;
        }

        return $contents;
    }

    /**
     * `externalWrite` is set when the markdown on disk is not the text this
     * sidecar was saved with (#1349).
     *
     * @return array{bytes: non-empty-string, externalWrite: bool}|null null when sidecar is missing or empty
     */
    public function getYjsSnapshot(Request $request, mixed $room): ?array
    {
        $virtual = $this->resolveReadablePath($request, $room);
        $this->assertLegacyClientAllowed($this->paths->virtualToStorageKey($virtual));
        $key = $this->paths->virtualToStorageKey($this->yjsSidecarPath($virtual));
        $disk = $this->storage->files();
        if (! $disk->fileExists($key)) {
            return null;
        }

        $size = (int) ($disk->size($key));
        if ($size <= 0) {
            return null;
        }

        $contents = $disk->get($key);
        if (! is_string($contents) || $contents === '') {
            return null;
        }

        return [
            'bytes' => $contents,
            'externalWrite' => $this->states->isExternalWrite($this->paths->virtualToStorageKey($virtual), $contents),
        ];
    }

    /**
     * Epic #2399: the document's current version (the open head, or the newest
     * sealed one) and the sha256 of the stored text this read returned; for a
     * `?format=yjs` read, of the text the sidecar was saved against. Empty for
     * a file without history yet. A read never seals.
     *
     * @return array<string, string>
     */
    public function versionHeaders(Request $request, mixed $room, ?string $text, ?string $sidecar = null): array
    {
        $key = $this->paths->virtualToStorageKey($this->resolveReadablePath($request, $room));
        try {
            $node = $this->fileNodes->liveByKey($key);
            $current = $node === null ? null : $this->versions->current((string) $node->node_id);
            if ($current === null) {
                return [];
            }

            return [
                VersionHeaders::VERSION_ID => $current->version_id,
                VersionHeaders::CONTENT_SHA256 => $text !== null ? hash('sha256', $text) : $this->states->savedContentHash($key, (string) $sidecar),
            ];
        } catch (\Throwable $e) {
            Log::error('file_version_read_failed', ['error' => $e->getMessage(), 'key' => $key]);

            return [];
        }
    }

    /**
     * Contract C7: the sidecar entity tag is the sha1 of the stored bytes.
     */
    public static function sidecarEtag(string $sidecarBytes): string
    {
        return '"'.sha1($sidecarBytes).'"';
    }

    /**
     * @param  array<string, mixed>  $body
     *                                      `versionId` / `contentSha256` (Epic #2399) come with a save that wrote the text.
     * @return array{ok: true, etag: string|null, versionId?: string, contentSha256?: string}
     */
    public function put(Request $request, array $body): array
    {
        $virtual = $this->resolveWritablePath($request, $body['room'] ?? null);
        $openedNodeId = $this->openedNodeId($request);
        $hasMarkdown = array_key_exists('markdown', $body);
        $hasYjs = array_key_exists('yjs', $body);
        if (! $hasMarkdown && ! $hasYjs) {
            $this->fail('nothing_to_save');
        }

        $markdown = null;
        if ($hasMarkdown) {
            if (! is_string($body['markdown'])) {
                $this->fail('invalid_markdown');
            }
            $markdown = $body['markdown'];
            if (strlen($markdown) > $this->maxTextBytes($virtual)) {
                $this->fail('markdown_too_large', 413);
            }
        }

        $yjsBytes = null;
        if ($hasYjs) {
            if (! is_string($body['yjs'])) {
                $this->fail('invalid_yjs');
            }
            $yjsBytes = $body['yjs'];
            if (strlen($yjsBytes) > $this->maxBaseBytes($virtual)) {
                $this->fail('yjs_too_large', 413);
            }
        }

        $disk = $this->storage->files();
        $sidecarKey = $this->paths->virtualToStorageKey($this->yjsSidecarPath($virtual));
        $documentKey = $this->paths->virtualToStorageKey($virtual);
        $username = $markdown !== null ? $this->actors->requirePrincipal($request)['username'] : null;
        // Check and write share one lock so two first opens cannot both pass
        // `If-None-Match: *`. The sidecar lands first; a failed markdown write
        // puts the previous sidecar back.
        $lock = $this->acquireDocumentLock($sidecarKey);
        $version = [];
        try {
            $this->assertOpenedFileIsStillHere($openedNodeId, $documentKey);
            $this->assertLegacyClientAllowed($documentKey);
            $this->assertSidecarPrecondition($request, $sidecarKey, $yjsBytes !== null);
            $previousSidecar = $this->readSidecarBytes($sidecarKey);
            $this->assertNoUnseenExternalWrite($request, $documentKey, $previousSidecar);
            $versionOptions = $markdown !== null ? $this->versionSave->options($request, $documentKey) : CollabVersionSave::NONE;
            $wroteSidecar = false;
            if ($yjsBytes !== null) {
                $disk->put($sidecarKey, $yjsBytes);
                $wroteSidecar = true;
            }
            if ($markdown !== null) {
                $version = $this->writeText(
                    (string) $username,
                    $documentKey,
                    $markdown,
                    $versionOptions,
                    function () use ($wroteSidecar, $sidecarKey, $previousSidecar): void {
                        if ($wroteSidecar) {
                            $this->restoreSidecar($sidecarKey, $previousSidecar);
                        }
                    },
                    fn () => $this->recordSidecarLink($documentKey, $markdown, $yjsBytes),
                );
            } elseif ($yjsBytes !== null) {
                $this->recordSidecarLink($documentKey, null, $yjsBytes);
            }
        } finally {
            $lock->release();
        }

        return ['ok' => true, 'etag' => $this->storedSidecarEtag($sidecarKey), ...$version];
    }

    /**
     * Write the text of a collab save, inside the document lock: the version
     * pre-write hook, the bytes, `$afterPut` (the sidecar link), the index and
     * version post-write hooks, and the mutation event. `$onPutFailure` puts
     * back whatever the save wrote before the text.
     *
     * @param  array{restoredFrom: string|null, mergesCheckpoint: string|null, editors: list<string>}  $versionOptions  from {@see CollabVersionSave::options()}, read before any write
     * @return array{versionId?: string, contentSha256?: string}
     */
    public function writeText(string $username, string $documentKey, string $markdown, array $versionOptions, callable $onPutFailure, callable $afterPut): array
    {
        $actor = WriteActor::fromUsername($username);
        // Version pre-write hook, inside the document lock; never the outside-write marker.
        $this->versionSave->before($documentKey, $actor, $versionOptions);
        try {
            $this->storage->files()->put($documentKey, $markdown);
        } catch (\Throwable $e) {
            $onPutFailure();
            throw $e;
        }
        $afterPut();
        $version = [];
        try {
            $node = $this->fileNodes->recordContentWrite($documentKey, hash('sha256', $markdown), $actor, WriteKind::Collab, $markdown);
            if ($node !== null) {
                $this->versionSave->after($node, hash('sha256', $markdown), $versionOptions);
            }
            $current = $node === null ? null : $this->versions->current((string) $node->node_id);
            if ($current !== null) {
                $version = ['versionId' => $current->version_id, 'contentSha256' => hash('sha256', $markdown)];
            }
        } catch (\Throwable $e) {
            Log::error('file_node_index_sync_failed', ['error' => $e->getMessage(), 'key' => $documentKey]);
        }
        $this->eventDispatch->fireMutation($username, 'collab', 'written', 'files/'.$documentKey);

        return $version;
    }

    /** @return array{restoredFrom: string|null, mergesCheckpoint: string|null, editors: list<string>} */
    public function versionOptions(Request $request, string $documentKey): array
    {
        return $this->versionSave->options($request, $documentKey);
    }

    /**
     * The log id of a document (#2446): its FileNode id. A file the index has
     * not seen yet is indexed first. Null when the key is not indexable.
     */
    public function logDocumentId(string $documentKey): ?string
    {
        $nodeId = CollabLogIds::fileNodeAt($documentKey);
        if ($nodeId !== null || ! $this->fileNodes->isIndexableKey($documentKey)) {
            return $nodeId;
        }
        try {
            $this->fileNodes->recordCreate($documentKey, null, null, WriteKind::Discovered);
        } catch (\Throwable $e) {
            Log::error('file_node_index_sync_failed', ['error' => $e->getMessage(), 'key' => $documentKey]);
        }

        return CollabLogIds::fileNodeAt($documentKey);
    }

    /**
     * #2446 phase 2: an old client (no `X-Wgw-Collab-Epoch`) never loads or
     * replaces the base of a document with a log or past `e0`. Nothing merges.
     */
    private function assertLegacyClientAllowed(string $documentKey): void
    {
        if (! CollabUpdateLog::epochsEnabled()) {
            return;
        }
        $nodeId = CollabLogIds::fileNodeAt($documentKey);
        if ($nodeId !== null && ! $this->log->isLegacyCompatible($nodeId)) {
            throw new CollabLogProblem(409, 'client_outdated');
        }
    }

    private function isSheetPath(string $virtual): bool
    {
        return in_array(strtolower(pathinfo($virtual, PATHINFO_EXTENSION)), self::SHEET_EXTENSIONS, true);
    }

    public function maxTextBytes(string $virtual): int
    {
        return $this->isSheetPath($virtual) ? self::MAX_SHEET_TEXT_BYTES : self::MAX_MARKDOWN_BYTES;
    }

    public function maxBaseBytes(string $virtual): int
    {
        return $this->isSheetPath($virtual) ? self::MAX_SHEET_BASE_BYTES : self::MAX_BASE_BYTES;
    }

    /**
     * #1751: Docs names the FileNode it opened in `?node=`. Without it a save
     * may create the file (older clients, a doc made offline).
     */
    public function openedNodeId(Request $request): ?string
    {
        $node = $request->query('node');
        if ($node === null || $node === '') {
            return null;
        }
        if (! is_string($node) || preg_match('/^fn-[0-9a-f]{32}$/', $node) !== 1) {
            $this->fail('invalid_node');
        }

        return $node;
    }

    /**
     * After a rename or move elsewhere the old path is empty, or holds another
     * file. Writing there would split the document, so the save is 404 and the
     * editor looks the id up again. A file the index has not seen yet passes.
     */
    public function assertOpenedFileIsStillHere(?string $nodeId, string $documentKey): void
    {
        if ($nodeId === null) {
            return;
        }
        if (! $this->storage->files()->fileExists($documentKey)) {
            $this->fail('not_found', 404);
        }
        $live = $this->fileNodes->liveByKey($documentKey);
        if ($live !== null && $live->node_id !== $nodeId) {
            $this->fail('not_found', 404);
        }
    }

    /**
     * #1349: which markdown the sidecar now belongs to. Only a save that
     * writes the sidecar links it: a markdown-only save leaves the old row,
     * so the next read still flags the new text. The bytes are already on
     * disk, so a failed row write logs and does not fail the save.
     */
    private function recordSidecarLink(string $documentKey, ?string $markdown, ?string $sidecar): void
    {
        if ($sidecar === null) {
            return;
        }
        try {
            if ($markdown === null) {
                $this->states->recordSidecar($documentKey, $sidecar);
            } else {
                $this->states->record($documentKey, $markdown, $sidecar);
            }
        } catch (\Throwable $e) {
            Log::error('doc_yjs_state_sync_failed', ['error' => $e->getMessage(), 'key' => $documentKey]);
        }
    }

    /**
     * Through the cache store, so app servers sharing the database share the lock.
     * The TTL frees a lock left by a dead request; the wait turns a stuck writer into a 503.
     */
    public function acquireDocumentLock(string $sidecarKey): Lock
    {
        $lock = Cache::lock(self::documentLockKey($sidecarKey), self::DOCUMENT_LOCK_TTL_SECONDS);
        try {
            $lock->block(self::DOCUMENT_LOCK_WAIT_SECONDS);
        } catch (LockTimeoutException) {
            $this->fail('lock_unavailable', 503);
        }

        return $lock;
    }

    public static function documentLockKey(string $sidecarKey): string
    {
        return 'collab-doc:'.sha1($sidecarKey);
    }

    public function readSidecarBytes(string $sidecarKey): ?string
    {
        $disk = $this->storage->files();
        if (! $disk->fileExists($sidecarKey)) {
            return null;
        }

        $contents = $disk->get($sidecarKey);

        return is_string($contents) && $contents !== '' ? $contents : null;
    }

    public function restoreSidecar(string $sidecarKey, ?string $previous): void
    {
        $disk = $this->storage->files();
        if ($previous === null) {
            if ($disk->fileExists($sidecarKey)) {
                $disk->delete($sidecarKey);
            }

            return;
        }

        $disk->put($sidecarKey, $previous);
    }

    /**
     * #1349: a client that holds the current sidecar tag would still write
     * over an outside edit it never saw. While the stored markdown is not
     * the text this sidecar was saved with, a save must name the text it saw
     * in `X-Wgw-External-Write` (that representation's entity tag). A newer
     * outside edit makes that tag stale, so it is refused again.
     */
    public function assertNoUnseenExternalWrite(
        Request $request,
        string $documentKey,
        ?string $sidecar,
    ): void {
        if ($sidecar === null || ! $this->states->isExternalWrite($documentKey, $sidecar)) {
            return;
        }

        $seen = (string) $request->headers->get(CollabExternalWrite::HEADER, '');
        if ($this->namesText($seen, $this->states->storedTextEtag($documentKey))) {
            return;
        }

        $this->fail('external_write', 409);
    }

    /**
     * The acknowledgement must name the text exactly. Unlike `If-Match`, a
     * `*` would acknowledge any outside text unseen, so it never matches.
     */
    private function namesText(string $header, string $stored): bool
    {
        foreach (explode(',', $header) as $candidate) {
            $candidate = trim($candidate);
            if (str_starts_with($candidate, 'W/')) {
                $candidate = substr($candidate, 2);
            }
            if ($candidate !== '' && $candidate !== '*' && hash_equals($stored, $candidate)) {
                return true;
            }
        }

        return false;
    }

    /**
     * C7: `If-Match` must name the stored sidecar, `If-None-Match: *` requires
     * there to be none. A yjs write over an existing sidecar must carry one of
     * the two; without it the save would blind-overwrite concurrent work.
     */
    public function assertSidecarPrecondition(
        Request $request,
        string $sidecarKey,
        bool $writesSidecar,
    ): void {
        $ifMatch = trim((string) $request->headers->get('If-Match', ''));
        $ifNoneMatch = trim((string) $request->headers->get('If-None-Match', ''));

        if ($ifMatch === '' && $ifNoneMatch === '') {
            if ($writesSidecar && $this->storedSidecarEtag($sidecarKey) !== null) {
                $this->fail('precondition_required', 428);
            }

            return;
        }

        $stored = $this->storedSidecarEtag($sidecarKey);
        if ($ifNoneMatch === '*' && $stored !== null) {
            $this->fail('precondition_failed', 412);
        }
        if ($ifMatch !== '' && ! $this->etagSatisfies($ifMatch, $stored)) {
            $this->fail('precondition_failed', 412);
        }
    }

    private function storedSidecarEtag(string $sidecarKey): ?string
    {
        $disk = $this->storage->files();
        if (! $disk->fileExists($sidecarKey)) {
            return null;
        }

        $contents = $disk->get($sidecarKey);
        if (! is_string($contents) || $contents === '') {
            return null;
        }

        return self::sidecarEtag($contents);
    }

    private function etagSatisfies(string $header, ?string $stored): bool
    {
        if ($stored === null) {
            return false;
        }
        if ($header === '*') {
            return true;
        }

        foreach (explode(',', $header) as $candidate) {
            $candidate = trim($candidate);
            if (str_starts_with($candidate, 'W/')) {
                $candidate = substr($candidate, 2);
            }
            if ($candidate !== '' && $candidate === $stored) {
                return true;
            }
        }

        return false;
    }

    public function yjsSidecarPath(string $documentVirtualPath): string
    {
        return CollabSidecarPaths::sidecarVirtualPath($this->paths, $documentVirtualPath);
    }

    /** Signed-in readers only. A path the caller may not read is not found. */
    public function resolveReadablePath(Request $request, mixed $room): string
    {
        return $this->readableDocument($request, $room)['path'];
    }

    /** As {@see resolveReadablePath()}, and a reader without edit rights is forbidden. */
    public function resolveWritablePath(Request $request, mixed $room): string
    {
        $document = $this->readableDocument($request, $room);
        // View-only member grants may load the document/Yjs snapshot read-only. Comment and
        // suggestion discussion persists via REST `/files/threads` (mayComment), not this PUT.
        if (! $document['mayEditContent']) {
            $this->fail('forbidden', 403);
        }

        return $document['path'];
    }

    /**
     * @return array{path: string, mayEditContent: bool}
     */
    private function readableDocument(Request $request, mixed $room): array
    {
        $this->readable ??= new \WeakMap;
        $byRoom = $this->readable[$request] ?? [];
        $memo = is_scalar($room) ? (string) $room : '';
        $byRoom[$memo] ??= $this->authorizeReadable($request, $room);
        $this->readable[$request] = $byRoom;

        return $byRoom[$memo];
    }

    /** @return array{path: string, mayEditContent: bool} */
    private function authorizeReadable(Request $request, mixed $room): array
    {
        $this->assertFilesEnabled();
        $principal = $this->actors->requirePrincipal($request);
        // Public share guests stay on the non-collab Docs shell; collab mesh is members-only.
        if ($principal['role'] === 'guest') {
            $this->fail('forbidden', 403);
        }
        // A `..` segment never resolves to another path: it is not found, like any path outside reach.
        if (is_string($room) && $this->paths->hasParentSegment($room)) {
            $this->fail('not_found', 404);
        }
        $virtual = $this->paths->normalizeVirtualPath($this->rooms->cleanDocumentPath($room));
        try {
            $rights = $this->authorizer->effectiveRights($virtual, $principal);
        } catch (\InvalidArgumentException) {
            $this->fail('not_found', 404);
        }
        if (! $rights['mayView']) {
            $this->fail('not_found', 404);
        }

        return ['path' => $virtual, 'mayEditContent' => $rights['mayEditContent']];
    }

    private function assertFilesEnabled(): void
    {
        $cfg = WgwSettings::normalized();
        if (! (bool) ($cfg[WgwSettings::FILES_ENABLED] ?? true)) {
            $this->fail('files_disabled', 503, 'WebDAV files are disabled for this site.');
        }
    }

    private function fail(string $error, int $status = 400, ?string $message = null): never
    {
        throw new RealtimeApiException($status, $error, $message);
    }
}
