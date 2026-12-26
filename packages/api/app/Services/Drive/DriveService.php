<?php

declare(strict_types=1);

namespace App\Services\Drive;

use App\Events\EventDispatch;
use App\Http\Support\RangeResponder;
use App\Models\Principal;
use App\Services\Auth\AdminRoleResolver;
use App\Services\Collab\CollabSidecarPaths;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Services\Jmap\FileNodes\FileNodeRelocator;
use App\Services\Versions\WriteActor;
use App\Services\Versions\WriteKind;
use App\Storage\StoragePaths;
use App\Storage\WgwStorage;
use App\Support\IsoTime;
use App\Support\WgwSettings;
use Illuminate\Contracts\Filesystem\Filesystem;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use Symfony\Component\HttpFoundation\Response;

final class DriveService
{
    public function __construct(
        private WgwStorage $storage,
        private StoragePaths $paths,
        private DriveGroupResolver $groups,
        private DriveShareAuthorizer $authorizer,
        private DriveShareService $shares,
        private DriveSessionStore $session,
        private DriveStarService $stars,
        private AdminRoleResolver $adminRoles,
        private FileNodeIndexService $fileNodes,
        private DriveTrashNames $trashNames,
        private FileNodeRelocator $relocator,
        private DrivePathBookkeeping $pathBookkeeping,
        private RangeResponder $ranges,
        private EventDispatch $eventDispatch = new EventDispatch([]),
    ) {}

    private function syncFileNodeIndex(callable $operation): void
    {
        try {
            $operation();
        } catch (\Throwable $e) {
            Log::error('file_node_index_sync_failed', ['error' => $e->getMessage()]);
        }
    }

    public function assertFilesEnabled(): void
    {
        $cfg = WgwSettings::normalized();
        if (! (bool) ($cfg[WgwSettings::FILES_ENABLED] ?? true)) {
            throw new \RuntimeException('WebDAV files are disabled for this site.');
        }
    }

    /**
     * @return array{username: string, name: string, role: string, roots: list<string>}
     */
    public function userContext(string $username): array
    {
        $this->assertFilesEnabled();
        $principal = Principal::query()->where('uri', 'principals/'.$username)->first();

        return [
            'username' => $username,
            'name' => (string) ($principal?->displayname ?: $username),
            'role' => $this->adminRoles->isAdmin($username) ? 'admin' : 'user',
            'roots' => ['/users', '/groups'],
        ];
    }

    /**
     * @param  array{username: string, role: string}  $principal
     * @return array{location: string, files: list<array<string, mixed>>}
     */
    public function listDirectory(array $principal, string $dir): array
    {
        $this->assertFilesEnabled();
        $dir = $this->paths->normalizeVirtualPath($dir);
        $listingContext = $this->authorizer->listingRightsContext($principal, $dir);
        if (! $listingContext->rightsFor($dir)['mayView']) {
            throw new DriveAccessDeniedException;
        }
        if (! $this->paths->isProvisionedDirectory($dir) && ! $this->disk()->directoryExists($this->paths->virtualToStorageKey($dir))) {
            throw new DriveNotFoundException('Directory not found.');
        }
        $this->session->setCwd($dir);

        return [
            'location' => $this->withTrailingSlash($dir),
            'files' => $this->listEntries($dir, $principal, false, null, $listingContext),
        ];
    }

    /**
     * @return array{location: string, files: list<array{type: string, path: string, name: string, size: int, time: int, permissions: int, myRights: array{mayView: bool, mayComment: bool, mayReview: bool, mayEditContent: bool, mayManageStructure: bool, mayShare: bool}, hasShares?: bool, hasPublicShare?: bool, hasTeamShare?: bool}>}
     */
    public function search(string $username, string $query, int $limit): array
    {
        $page = $this->searchPage($username, $query, $limit, 0);

        return ['location' => $page['location'], 'files' => $page['files']];
    }

    /**
     * One page of a search: `$offset` results are skipped, `hasMore` says whether a
     * next page exists (#3141).
     *
     * @return array{location: string, files: list<array{type: string, path: string, name: string, size: int, time: int, permissions: int, myRights: array{mayView: bool, mayComment: bool, mayReview: bool, mayEditContent: bool, mayManageStructure: bool, mayShare: bool}, hasShares?: bool, hasPublicShare?: bool, hasTeamShare?: bool}>, hasMore: bool}
     */
    public function searchPage(string $username, string $query, int $limit, int $offset): array
    {
        $this->assertFilesEnabled();
        $principal = [
            'username' => $username,
            'role' => $this->adminRoles->isAdmin($username) ? 'admin' : 'user',
        ];
        $query = trim($query);
        if ($query === '' || mb_strlen($query) < 2) {
            return ['location' => '/', 'files' => [], 'hasMore' => false];
        }

        $limit = max(1, min(100, $limit));
        $entries = $this->listEntries('/', $principal, true, $query);

        return [
            'location' => '/',
            'files' => array_slice($entries, max(0, $offset), $limit),
            'hasMore' => count($entries) > max(0, $offset) + $limit,
        ];
    }

    /**
     * @return array{cwd: string}
     */
    public function changeDirectory(string $username, string $to): array
    {
        $this->assertFilesEnabled();
        $groupSlugs = $this->groups->allowedGroupSlugs($username);
        $to = $this->paths->normalizeVirtualPath($to);
        if (! $this->paths->isPathAllowed($to, $username, $groupSlugs, false)) {
            $to = '/';
        }
        $this->session->setCwd($to);

        return ['cwd' => $to];
    }

    /** @param array{username: string, role: string} $principal */
    public function createItem(
        array $principal,
        string $name,
        string $type,
        ?string $cwd,
    ): string {
        $this->assertFilesEnabled();
        $username = $principal['username'];
        $groupSlugs = $this->groups->allowedGroupSlugs($username);
        $name = $this->validateItemName($name);
        if ($type !== 'dir' && $type !== 'file') {
            throw new \InvalidArgumentException('Invalid item type. Use "dir" or "file".');
        }

        $parent = $this->resolveParentPath($cwd, $principal, $username, $groupSlugs);
        $this->assertExplicitParentAllowed($parent, $principal);
        $newPath = $this->paths->normalizeVirtualPath($parent.'/'.$name);
        $this->authorizer->assertMayManageStructure($newPath, $principal);

        $disk = $this->disk();
        $key = $this->paths->virtualToStorageKey($newPath);
        if ($type === 'dir') {
            if ($disk->directoryExists($key)) {
                throw new \InvalidArgumentException('Item already exists.');
            }
            $disk->makeDirectory($key);
        } else {
            if ($disk->fileExists($key)) {
                throw new \InvalidArgumentException('Item already exists.');
            }
            $disk->put($key, '');
        }
        $this->syncFileNodeIndex(fn () => $this->fileNodes->recordCreate($key, $type === 'dir' ? null : hash('sha256', ''), WriteActor::fromUsername($username), WriteKind::Create));
        $this->eventDispatch->fireMutation($username, 'drive', 'created', 'files/'.$key);

        return 'Created';
    }

    /** @param array{username: string, role: string} $principal */
    public function renameItem(
        array $principal,
        string $destination,
        string $from,
        string $toName,
    ): string {
        $this->assertFilesEnabled();
        $destination = $this->paths->normalizeVirtualPath($destination);
        $toName = $this->validateItemName($toName);
        $fromPath = str_contains($from, '/')
            ? $this->paths->normalizeVirtualPath($from)
            : $this->paths->normalizeVirtualPath($destination.'/'.$this->validateItemName($from));
        $toPath = $this->paths->normalizeVirtualPath($destination.'/'.$toName);

        $this->authorizer->assertMoveWithinScope($fromPath, $toPath, $principal);

        $disk = $this->disk();
        $fromKey = $this->paths->virtualToStorageKey($fromPath);
        $toKey = $this->paths->virtualToStorageKey($toPath);
        if (! $disk->exists($fromKey)) {
            throw new \InvalidArgumentException('Source not found.');
        }
        if ($disk->exists($toKey)) {
            if ($this->trashNames->isTrashDestination($destination)) {
                $toName = $this->trashNames->unique($disk, $this->paths->virtualToStorageKey($destination), $toName);
                $toPath = $this->paths->normalizeVirtualPath($destination.'/'.$toName);
                $toKey = $this->paths->virtualToStorageKey($toPath);
            } else {
                throw new \InvalidArgumentException('Destination already exists.');
            }
        }
        if (! $disk->move($fromKey, $toKey)) {
            throw new \RuntimeException('Rename failed.');
        }
        $this->pathBookkeeping->afterMove($fromKey, $toKey);

        return 'Renamed';
    }

    /**
     * @param  array{username: string, role: string}  $principal
     * @param  list<array{path?: string, type?: string}>  $items
     */
    public function deleteItems(array $principal, array $items): string
    {
        $this->assertFilesEnabled();
        $disk = $this->disk();

        foreach ($items as $item) {
            $path = $this->paths->normalizeVirtualPath((string) ($item['path'] ?? '/'));
            $this->authorizer->assertMayManageStructure($path, $principal);
            $this->authorizer->assertNotGrantScopeRoot($path, $principal);
            $key = $this->paths->virtualToStorageKey($path);
            $node = $this->fileNodes->liveByKey($key) ?? $this->fileNodes->recordCreate($key, null, null, WriteKind::Discovered);
            if ($node !== null && $this->relocator->trashIfGrantee($node, $principal)) {
                continue;
            }
            if ($disk->directoryExists($key)) {
                $disk->deleteDirectory($key);
            } elseif ($disk->exists($key)) {
                $disk->delete($key);
            }
            $this->pathBookkeeping->afterDelete($key);
        }

        return 'Deleted';
    }

    /**
     * The caller's stars on items they may still view. A star on an item they lost access to stays hidden.
     *
     * @param  array{username: string, role: string}  $principal
     * @return list<string>
     */
    public function listStarredPaths(array $principal): array
    {
        $this->assertFilesEnabled();

        return $this->stars->listPaths($principal['username'], fn (string $path): bool => $this->authorizer->mayView($path, $principal));
    }

    /**
     * A star is per user, so anyone who may view the item may star or unstar it for themselves.
     *
     * @param  array{username: string, role: string}  $principal
     */
    public function updateStar(array $principal, string $path, bool $starred): string
    {
        $this->assertFilesEnabled();
        $path = $this->paths->normalizeVirtualPath($path);
        $this->authorizer->assertMayRead($path, $principal);
        $this->stars->setStarred($principal['username'], $path, $starred);

        return 'Updated';
    }

    /**
     * @param  array{username: string, role: string}  $principal
     */
    public function assertReadableFile(array $principal, string $path): void
    {
        $this->assertFilesEnabled();
        $virtual = $this->paths->normalizeVirtualPath($path);
        $this->authorizer->assertMayRead($virtual, $principal);

        $disk = $this->disk();
        $key = $this->paths->virtualToStorageKey($virtual);
        if (! $disk->fileExists($key)) {
            throw new DriveNotFoundException('File not found.');
        }
    }

    /**
     * @param  array{username: string, role: string}  $principal
     * @return array{path: string, mime: string, size: int, truncated: bool, text: string}
     */
    public function readTextPreview(array $principal, string $path, int $maxBytes = 65536): array
    {
        $this->assertReadableFile($principal, $path);
        $virtual = $this->paths->normalizeVirtualPath($path);
        $disk = $this->disk();
        $key = $this->paths->virtualToStorageKey($virtual);
        $size = (int) ($disk->fileSize($key) ?: 0);
        $mime = (string) ($disk->mimeType($key) ?: 'application/octet-stream');
        $allowed = str_starts_with($mime, 'text/')
            || in_array($mime, [
                'application/json',
                'application/xml',
                'application/javascript',
                'application/x-yaml',
                'application/yaml',
            ], true)
            || str_ends_with(strtolower($virtual), '.md')
            || str_ends_with(strtolower($virtual), '.txt');
        if (! $allowed) {
            throw new \InvalidArgumentException('File type is not available as a text preview.');
        }
        if ($size > $maxBytes) {
            throw new \InvalidArgumentException('File is too large to preview via MCP.');
        }
        $contents = (string) $disk->read($key);

        return [
            'path' => $virtual,
            'mime' => $mime,
            'size' => $size,
            'truncated' => false,
            'text' => $contents,
        ];
    }

    /**
     * @param  array{username: string, role: string}  $principal
     * @return array{ok: true, path: string, size: int}
     */
    public function writeText(array $principal, string $path, string $text, int $maxBytes = 65536): array
    {
        $this->assertFilesEnabled();
        if (strlen($text) > $maxBytes) {
            throw new \InvalidArgumentException('File is too large to write via MCP.');
        }

        $virtual = $this->paths->normalizeVirtualPath($path);
        $disk = $this->disk();
        $key = $this->paths->virtualToStorageKey($virtual);
        if ($disk->fileExists($key)) {
            $this->authorizer->assertMayEditContent($virtual, $principal);
        } else {
            $this->authorizer->assertMayManageStructure($virtual, $principal);
            $parent = $this->paths->normalizeVirtualPath(dirname($virtual));
            $parentKey = $this->paths->virtualToStorageKey($parent);
            if ($parent !== '/' && $parentKey !== '' && ! $disk->directoryExists($parentKey)) {
                throw new \InvalidArgumentException('Parent directory not found.');
            }
        }

        $this->syncFileNodeIndex(fn () => $this->fileNodes->recordBeforeVersionedWrite($key, WriteActor::fromPrincipal($principal), WriteKind::Outside));
        $disk->put($key, $text);
        $this->syncFileNodeIndex(fn () => $this->fileNodes->recordContentWrite($key, hash('sha256', $text), WriteActor::fromPrincipal($principal), WriteKind::Outside));

        return [
            'ok' => true,
            'path' => $virtual,
            'size' => strlen($text),
        ];
    }

    /**
     * @param  array{username: string, role: string}  $principal
     * @return array{ok: true, path: string}
     */
    public function mkdir(array $principal, string $path): array
    {
        $virtual = $this->paths->normalizeVirtualPath($path);
        if ($virtual === '/' || $virtual === '') {
            throw new \InvalidArgumentException('Invalid directory path.');
        }
        $name = basename($virtual);
        $parent = $this->paths->normalizeVirtualPath(dirname($virtual));
        $this->createItem($principal, $name, 'dir', $parent);

        return ['ok' => true, 'path' => $virtual];
    }

    /**
     * @param  array{username: string, role: string}  $principal
     * @return array{ok: true, from: string, to: string}
     */
    public function movePath(array $principal, string $from, string $to): array
    {
        $fromPath = $this->paths->normalizeVirtualPath($from);
        $toPath = $this->paths->normalizeVirtualPath($to);
        $destination = $this->paths->normalizeVirtualPath(dirname($toPath));
        $this->renameItem($principal, $destination, $fromPath, basename($toPath));

        return ['ok' => true, 'from' => $fromPath, 'to' => $toPath];
    }

    /** @param array{username: string, role: string} $principal */
    public function downloadResponse(array $principal, string $path, Request $request): Response
    {
        $this->assertReadableFile($principal, $path);
        $virtual = $this->paths->normalizeVirtualPath($path);

        return $this->streamDownload($virtual, $request);
    }

    /**
     * @param  array{username: string, role: string}  $principal
     */
    public function downloadResponseByNodeId(array $principal, string $nodeId, Request $request): Response
    {
        $virtual = $this->assertReadableNodeId($principal, $nodeId);

        return $this->streamDownload($virtual, $request);
    }

    /**
     * @param  array{username: string, role: string}  $principal
     */
    public function assertReadableNodeId(array $principal, string $nodeId): string
    {
        $this->assertFilesEnabled();
        $node = $this->fileNodes->liveByNodeId($nodeId);
        if ($node === null || $node->is_dir) {
            throw new \RuntimeException('File not found.');
        }
        $virtual = $this->paths->normalizeVirtualPath('/'.ltrim((string) $node->storage_key, '/'));
        try {
            $this->authorizer->assertMayRead($virtual, $principal);
        } catch (\InvalidArgumentException) {
            // Same answer as an unknown id: the status must not tell that the node exists.
            throw new \RuntimeException('File not found.');
        }
        $key = $this->paths->virtualToStorageKey($virtual);
        if (! $this->disk()->fileExists($key)) {
            throw new \RuntimeException('File not found.');
        }

        return $virtual;
    }

    /** Streamed with Range and If-Range support; Content-Length from the file at stream time (#1500). */
    private function streamDownload(string $virtual, Request $request): Response
    {
        $key = $this->paths->virtualToStorageKey($virtual);
        $name = str_replace('"', '', basename($virtual));
        $stream = $this->disk()->readStream($key);
        if (! is_resource($stream)) {
            throw new \RuntimeException('File not found.');
        }

        // Validators from the opened file, not the index: they describe the
        // bytes being sent even after an out-of-band write the index has not
        // seen, and a hash-pending file has no true hash yet. Without an
        // explicit Cache-Control, Last-Modified makes Symfony send
        // `private, must-revalidate`, which lets browsers reuse the body by
        // heuristic freshness.
        return $this->ranges->respond($request, $stream, [
            'Content-Type' => $this->disk()->mimeType($key) ?: 'application/octet-stream',
            'Content-Disposition' => 'inline; filename="'.$name.'"',
            'Cache-Control' => 'private, no-cache',
        ] + RangeResponder::fileValidators($stream));
    }

    /**
     * @param  array{username: string, role: string}  $principal
     * @return list<array{type: string, path: string, name: string, size: int, time: int, permissions: int, myRights: array{mayView: bool, mayComment: bool, mayReview: bool, mayEditContent: bool, mayManageStructure: bool, mayShare: bool}, hasShares?: bool, hasPublicShare?: bool, hasTeamShare?: bool}>
     */
    private function listEntries(
        string $virtualDir,
        array $principal,
        bool $recursive,
        ?string $nameQuery,
        ?DriveShareListingRightsContext $listingContext = null,
    ): array {
        $disk = $this->disk();
        $query = $nameQuery !== null ? mb_strtolower($nameQuery) : null;

        if ($virtualDir === '/' && ! $recursive) {
            $out = [];
            foreach (['/users', '/groups'] as $root) {
                try {
                    $this->authorizer->assertMayRead($root, $principal);
                } catch (\InvalidArgumentException) {
                    continue;
                }
                $key = ltrim($root, '/');
                if (! $disk->directoryExists($key)) {
                    continue;
                }
                $out[] = $this->serializeEntry($root, true, 0, (int) ($disk->lastModified($key)), $principal);
            }

            return $this->annotateHasShares($principal, $this->sortEntries($out));
        }

        $prefix = $this->paths->virtualToStorageKey($virtualDir);
        if ($prefix !== '' && ! $disk->directoryExists($prefix)) {
            return [];
        }

        if ($recursive) {
            return $this->searchRecursive($disk, $principal, $query);
        }

        $out = [];
        $listingContext ??= $this->listingRightsContext($principal, $virtualDir);
        $dirPrefix = $prefix === '' ? '' : rtrim($prefix, '/').'/';
        foreach ($disk->directories($prefix) as $dirKey) {
            $virt = $this->paths->normalizeVirtualPath('/'.$dirKey);
            if (! $this->mayIncludeInListing($virt, $principal, $listingContext)) {
                continue;
            }
            if ($this->isHiddenBrowsePath($virt)) {
                continue;
            }
            $out[] = $this->serializeEntry($virt, true, 0, (int) ($disk->lastModified($dirKey)), $principal, $listingContext);
        }
        foreach ($disk->files($prefix) as $fileKey) {
            $virt = $this->paths->normalizeVirtualPath('/'.$fileKey);
            if (! $this->mayIncludeInListing($virt, $principal, $listingContext)) {
                continue;
            }
            if ($this->isHiddenBrowsePath($virt)) {
                continue;
            }
            $out[] = $this->serializeEntry(
                $virt,
                false,
                (int) ($disk->size($fileKey)),
                (int) ($disk->lastModified($fileKey)),
                $principal,
                $listingContext,
            );
        }

        return $this->annotateHasShares($principal, $this->sortEntries($out));
    }

    /**
     * @param  array{username: string, role: string}  $principal
     * @param  list<array{type: string, path: string, name: string, size: int, time: int, permissions: int, myRights: array{mayView: bool, mayComment: bool, mayReview: bool, mayEditContent: bool, mayManageStructure: bool, mayShare: bool}}>  $entries
     * @return list<array{type: string, path: string, name: string, size: int, time: int, permissions: int, myRights: array{mayView: bool, mayComment: bool, mayReview: bool, mayEditContent: bool, mayManageStructure: bool, mayShare: bool}, hasShares?: bool, hasPublicShare?: bool, hasTeamShare?: bool}>
     */
    private function annotateHasShares(array $principal, array $entries): array
    {
        if ($principal['role'] === 'guest' || $entries === []) {
            return $entries;
        }

        $paths = array_map(static fn (array $entry): string => (string) $entry['path'], $entries);
        $indicators = $this->shares->shareIndicatorsForPaths($principal['username'], $paths);
        if ($indicators === []) {
            return $entries;
        }

        foreach ($entries as &$entry) {
            $path = $this->paths->normalizeVirtualPath((string) $entry['path']);
            $flags = $indicators[$path] ?? null;
            if ($flags === null) {
                continue;
            }
            if ($flags['hasPublicShare']) {
                $entry['hasPublicShare'] = true;
            }
            if ($flags['hasTeamShare']) {
                $entry['hasTeamShare'] = true;
            }
            if ($flags['hasPublicShare'] || $flags['hasTeamShare']) {
                $entry['hasShares'] = true;
            }
        }
        unset($entry);

        return $entries;
    }

    /**
     * @param  array{username: string, role: string}  $principal
     * @return list<array{type: string, path: string, name: string, size: int, time: int, permissions: int, myRights: array{mayView: bool, mayComment: bool, mayReview: bool, mayEditContent: bool, mayManageStructure: bool, mayShare: bool}}>
     */
    private function searchRecursive(
        Filesystem $disk,
        array $principal,
        ?string $query,
    ): array {
        $out = [];
        foreach ($disk->allFiles() as $fileKey) {
            $virt = $this->paths->normalizeVirtualPath('/'.$fileKey);
            try {
                $this->authorizer->assertMayRead($virt, $principal);
            } catch (\InvalidArgumentException) {
                continue;
            }
            if ($this->isHiddenBrowsePath($virt)) {
                continue;
            }
            $name = basename($virt);
            if ($query !== null && ! str_contains(mb_strtolower($name), $query)) {
                continue;
            }
            $isDir = false;
            $out[] = $this->serializeEntry(
                $virt,
                $isDir,
                (int) ($disk->size($fileKey)),
                (int) ($disk->lastModified($fileKey)),
                $principal,
            );
            if (count($out) >= 400) {
                break;
            }
        }

        foreach ($disk->allDirectories() as $dirKey) {
            $virt = $this->paths->normalizeVirtualPath('/'.$dirKey);
            try {
                $this->authorizer->assertMayRead($virt, $principal);
            } catch (\InvalidArgumentException) {
                continue;
            }
            if ($this->isHiddenBrowsePath($virt)) {
                continue;
            }
            $name = basename($virt);
            if ($query !== null && ! str_contains(mb_strtolower($name), $query)) {
                continue;
            }
            $out[] = $this->serializeEntry($virt, true, 0, (int) ($disk->lastModified($dirKey)), $principal);
            if (count($out) >= 400) {
                break;
            }
        }

        if ($query !== null) {
            usort(
                $out,
                static function (array $a, array $b) use ($query): int {
                    $ap = str_starts_with(mb_strtolower($a['name']), $query) ? 0 : 1;
                    $bp = str_starts_with(mb_strtolower($b['name']), $query) ? 0 : 1;
                    if ($ap !== $bp) {
                        return $ap <=> $bp;
                    }
                    if ($a['type'] !== $b['type']) {
                        return $a['type'] === 'dir' ? -1 : 1;
                    }

                    return strnatcasecmp($a['name'], $b['name']);
                }
            );
        }

        return $out;
    }

    /**
     * @param  list<array{type: string, path: string, name: string, size: int, time: int, permissions: int, myRights: array{mayView: bool, mayComment: bool, mayReview: bool, mayEditContent: bool, mayManageStructure: bool, mayShare: bool}}>  $entries
     * @return list<array{type: string, path: string, name: string, size: int, time: int, permissions: int, myRights: array{mayView: bool, mayComment: bool, mayReview: bool, mayEditContent: bool, mayManageStructure: bool, mayShare: bool}}>
     */
    private function sortEntries(array $entries): array
    {
        usort(
            $entries,
            static function (array $a, array $b): int {
                if ($a['type'] !== $b['type']) {
                    return $a['type'] === 'dir' ? -1 : 1;
                }

                return strnatcasecmp($a['name'], $b['name']);
            }
        );

        return $entries;
    }

    /**
     * @param  array{username: string, role: string}  $principal
     * @return array{type: string, path: string, name: string, size: int, time: int, modifiedAt: string, permissions: int, myRights: array{mayView: bool, mayComment: bool, mayReview: bool, mayEditContent: bool, mayManageStructure: bool, mayShare: bool}}
     */
    private function serializeEntry(
        string $virtualPath,
        bool $isDir,
        int $size,
        int $time,
        array $principal,
        ?DriveShareListingRightsContext $listingContext = null,
    ): array {
        $path = $this->paths->normalizeVirtualPath($virtualPath);
        $rights = $listingContext?->rightsFor($path) ?? $this->authorizer->effectiveRights($path, $principal);

        return [
            'type' => $isDir ? 'dir' : 'file',
            'path' => $path,
            'name' => basename($path),
            'size' => max(0, $size),
            'time' => max(0, $time),
            'modifiedAt' => IsoTime::fromUnix(max(0, $time)),
            'permissions' => 0,
            'myRights' => $rights,
        ];
    }

    /**
     * @param  array{username: string, role: string}  $principal
     */
    private function mayIncludeInListing(
        string $virtualPath,
        array $principal,
        ?DriveShareListingRightsContext $listingContext,
    ): bool {
        if ($listingContext !== null) {
            return $listingContext->listsEveryEntry() || $listingContext->rightsFor($virtualPath)['mayView'];
        }

        try {
            $this->authorizer->assertMayRead($virtualPath, $principal);
        } catch (\InvalidArgumentException) {
            return false;
        }

        return true;
    }

    /**
     * @param  array{username: string, role: string}  $principal
     */
    private function listingRightsContext(array $principal, string $virtualDir): ?DriveShareListingRightsContext
    {
        if ($virtualDir === '/') {
            return null;
        }

        return $this->authorizer->listingRightsContext($principal, $virtualDir);
    }

    /**
     * @param  array{username: string, role: string}  $principal
     */
    private function assertExplicitParentAllowed(?string $cwd, array $principal): void
    {
        if ($cwd === null || trim($cwd) === '') {
            return;
        }

        $requested = $this->paths->normalizeVirtualPath($cwd);
        $this->authorizer->assertMayManageStructure($requested, $principal);
    }

    /**
     * @param  array{username: string, role: string}  $principal
     * @param  list<string>  $groupSlugs
     */
    private function resolveParentPath(?string $cwd, array $principal, string $username, array $groupSlugs): string
    {
        if ($cwd !== null && trim($cwd) !== '') {
            return $this->paths->normalizeVirtualPath($cwd);
        }

        if ($principal['role'] === 'guest') {
            throw new \InvalidArgumentException('Missing path query parameter.');
        }

        return $this->session->resolveCwd($cwd, $username, $groupSlugs);
    }

    private function validateItemName(string $name): string
    {
        $name = trim($name);
        if (
            $name === ''
            || $name === '.'
            || $name === '..'
            || str_contains($name, '/')
            || str_contains($name, '\\')
            || str_contains($name, "\0")
        ) {
            throw new \InvalidArgumentException('Invalid item name.');
        }

        return $name;
    }

    private function withTrailingSlash(string $virtualPath): string
    {
        $path = $this->paths->normalizeVirtualPath($virtualPath);

        return $path === '/' ? '/' : $path.'/';
    }

    private function isHiddenBrowsePath(string $virtualPath): bool
    {
        return DriveHiddenPaths::isHidden($virtualPath) || CollabSidecarPaths::isHiddenBrowseVirtualPath($virtualPath);
    }

    private function disk(): Filesystem
    {
        return $this->storage->files();
    }
}
