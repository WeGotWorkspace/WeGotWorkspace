<?php

declare(strict_types=1);

namespace App\Services\Search;

use App\Exceptions\ApiHttpException;
use App\Http\RateLimiting\WgwApiRateLimiters;
use App\Models\Card;
use App\Services\Drive\DriveGroupResolver;
use App\Services\Drive\DriveShareService;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Storage\StoragePaths;
use App\Support\IsoTime;

final class UnifiedSearchService
{
    public const MAX_QUERY_LENGTH = 200;

    public const MAX_OFFSET = 1000;

    public function __construct(
        private DriveGroupResolver $groups,
        private SearchTokenService $tokens,
        private SearchDocumentStore $store,
        private DriveShareService $shares,
        private StoragePaths $paths,
        private FileNodeIndexService $fileNodes,
    ) {}

    /**
     * @param  list<string>  $sources
     * @param  array{
     *   categories?: list<string>,
     *   extensions?: list<string>,
     *   modified_from?: string|int|null,
     *   modified_to?: string|int|null,
     *   path_prefix?: string|null
     * }  $filters
     * @return array{
     *   query: string,
     *   limit: int,
     *   offset: int,
     *   hasMore: bool,
     *   sources: list<string>,
     *   filters: array<string, mixed>,
     *   results: list<array<string, mixed>>
     * }
     */
    public function search(string $username, string $query, int $limit, array $sources, array $filters = [], int $offset = 0): array
    {
        $query = trim($query);
        if (mb_strlen($query) > self::MAX_QUERY_LENGTH) {
            throw new ApiHttpException(400, 'Search query is too long.', 'query_too_long');
        }
        $limit = max(1, min(100, $limit));
        $offset = max(0, min(self::MAX_OFFSET, $offset));
        $allowedSources = array_values(array_intersect(['file', 'note', 'carddav'], $sources));
        $normalizedFilters = $this->normalizeFilters($filters);
        $tokens = $this->tokens->tokenize($query, SearchTokenService::MAX_QUERY_TOKENS);
        $browseMode = $query === '' && $this->isBrowseMode($allowedSources);
        if (! $browseMode && ($query === '' || $tokens === [])) {
            return [
                'query' => $query,
                'limit' => $limit,
                'offset' => $offset,
                'hasMore' => false,
                'sources' => $allowedSources === [] ? ['file', 'note', 'carddav'] : $allowedSources,
                'filters' => self::presentFilters($normalizedFilters),
                'results' => [],
            ];
        }

        // Browse mode has no tokens and no LIKE scans, so it stays on the
        // account bucket. A token query is the scan the search bucket exists for.
        if ($tokens !== []) {
            WgwApiRateLimiters::consumeSearch($username);
        }

        $rows = $this->store->search(
            $username,
            $this->groups->allowedGroupSlugs($username),
            $tokens,
            $limit,
            $allowedSources,
            $normalizedFilters,
            $offset
        );

        $results = [];
        foreach ($rows as $row) {
            $metadata = [];
            if (is_string($row['metadata_json'] ?? null) && trim((string) $row['metadata_json']) !== '') {
                $decoded = json_decode((string) $row['metadata_json'], true);
                if (is_array($decoded)) {
                    $metadata = $decoded;
                }
            }
            $title = is_string($row['title'] ?? null) ? $row['title'] : '';
            $body = is_string($row['body_text'] ?? null) ? $row['body_text'] : '';
            $snippet = $this->snippetForTokens($body, $tokens);
            $results[] = [
                'id' => (int) ($row['id'] ?? 0),
                'sourceType' => (string) ($row['source_type'] ?? ''),
                'sourceSubtype' => $row['source_subtype'] ?? null,
                'sourceKey' => (string) ($row['source_key'] ?? ''),
                'title' => $title,
                'extension' => $row['extension'] ?? null,
                'category' => $row['category'] ?? null,
                'contentType' => $row['content_type'] ?? null,
                'size' => (int) ($row['size'] ?? 0),
                'modifiedAt' => IsoTime::fromUnixOrNull((int) ($row['modified_at_ts'] ?? 0)),
                // Deprecated: Unix seconds for one release; removed in #3146.
                'modifiedTime' => (int) ($row['modified_at_ts'] ?? 0),
                'snippet' => $snippet,
                'tokenScore' => (int) ($row['token_score'] ?? 0),
                'metadata' => $metadata,
            ];
        }

        return [
            'query' => $query,
            'limit' => $limit,
            'offset' => $offset,
            'hasMore' => $offset >= self::MAX_OFFSET ? false : count($results) >= $limit,
            'sources' => $allowedSources === [] ? ['file', 'note', 'carddav'] : $allowedSources,
            'filters' => self::presentFilters($normalizedFilters),
            'results' => $this->annotateNodeIds($this->annotateHasShares($username, $results)),
        ];
    }

    /**
     * Adds `nodeId` (the FileNode id `/files/node` returns) to file results, so
     * Docs opens a row by id without a path lookup first (#1976). One query per
     * page; a file the FileNode index does not know yet gets no id.
     *
     * @param  list<array<string, mixed>>  $results
     * @return list<array<string, mixed>>
     */
    private function annotateNodeIds(array $results): array
    {
        $keysByIndex = [];
        foreach ($results as $index => $result) {
            if (($result['sourceType'] ?? '') !== 'file') {
                continue;
            }
            $sourceKey = trim((string) ($result['sourceKey'] ?? ''));
            if ($sourceKey !== '') {
                $keysByIndex[$index] = $this->paths->virtualToStorageKey('/'.$sourceKey);
            }
        }
        $ids = $this->fileNodes->liveFileNodeIdsByKey(array_values($keysByIndex));
        foreach ($keysByIndex as $index => $key) {
            if (isset($ids[$key])) {
                $results[$index]['nodeId'] = $ids[$key];
            }
        }

        return $results;
    }

    /**
     * @param  list<array<string, mixed>>  $results
     * @return list<array<string, mixed>>
     */
    private function annotateHasShares(string $username, array $results): array
    {
        if ($results === []) {
            return $results;
        }

        $pathsByIndex = [];
        foreach ($results as $index => $result) {
            $sourceType = (string) ($result['sourceType'] ?? '');
            if (! in_array($sourceType, ['file', 'note'], true)) {
                continue;
            }
            $sourceKey = trim((string) ($result['sourceKey'] ?? ''));
            if ($sourceKey === '') {
                continue;
            }
            $pathsByIndex[$index] = $this->paths->normalizeVirtualPath('/'.$sourceKey);
        }

        if ($pathsByIndex === []) {
            return $results;
        }

        $sharedPaths = $this->shares->shareIndicatorsForPaths($username, array_values($pathsByIndex));
        if ($sharedPaths === []) {
            return $results;
        }

        foreach ($pathsByIndex as $index => $path) {
            $flags = $sharedPaths[$path] ?? null;
            if ($flags === null) {
                continue;
            }
            if (! is_array($results[$index]['metadata'] ?? null)) {
                $results[$index]['metadata'] = [];
            }
            if ($flags['hasPublicShare']) {
                $results[$index]['metadata']['hasPublicShare'] = true;
            }
            if ($flags['hasTeamShare']) {
                $results[$index]['metadata']['hasTeamShare'] = true;
            }
            if ($flags['hasPublicShare'] || $flags['hasTeamShare']) {
                $results[$index]['metadata']['hasShares'] = true;
            }
        }

        return $results;
    }

    /**
     * Browse (no query) lists files only: every allowed source must be `file`.
     * Extensions and categories narrow it but are not required.
     *
     * @param  list<string>  $allowedSources
     */
    private function isBrowseMode(array $allowedSources): bool
    {
        if ($allowedSources === []) {
            return false;
        }

        return array_values(array_diff($allowedSources, ['file'])) === [];
    }

    /**
     * @return array{content:string,content_type:string,filename:string}|null
     */
    public function downloadRecord(string $username, string $sourceType, string $sourceKey): ?array
    {
        if ($sourceType !== 'carddav') {
            return null;
        }

        $doc = $this->store->findAccessibleDocument(
            $username,
            $this->groups->allowedGroupSlugs($username),
            $sourceType,
            $sourceKey
        );
        if ($doc === null) {
            return null;
        }

        [$principal, $bookUri, $cardUri] = explode('|', $sourceKey, 3);
        $row = Card::query()
            ->from('cards as c')
            ->join('addressbooks as a', 'a.id', '=', 'c.addressbookid')
            ->where('a.principaluri', 'principals/'.$principal)
            ->where('a.uri', $bookUri)
            ->where('c.uri', $cardUri)
            ->select(['c.carddata', 'c.uri'])
            ->first();
        if ($row === null) {
            return null;
        }

        $filename = $this->downloadName((string) ($row->uri ?? $cardUri), 'vcf');

        return [
            'content' => (string) ($row->carddata ?? ''),
            'content_type' => 'text/vcard; charset=utf-8',
            'filename' => $filename,
        ];
    }

    /**
     * @param  array{
     *   categories?: list<string>,
     *   extensions?: list<string>,
     *   modified_from?: string|int|null,
     *   modified_to?: string|int|null,
     *   path_prefix?: string|null
     * }  $filters
     * @return array{
     *   categories: list<string>,
     *   extensions: list<string>,
     *   modified_from: int|null,
     *   modified_to: int|null,
     *   path_prefix: string|null
     * }
     */
    private function normalizeFilters(array $filters): array
    {
        $categories = isset($filters['categories'])
            ? array_values(array_unique(array_values(array_filter(
                array_map(static fn (string $v): string => trim($v), $filters['categories']),
                static fn (string $v): bool => $v !== ''
            ))))
            : [];
        $extensions = isset($filters['extensions'])
            ? array_values(array_unique(array_values(array_filter(
                array_map(static fn (string $v): string => strtolower(trim($v)), $filters['extensions']),
                static fn (string $v): bool => $v !== ''
            ))))
            : [];
        $modifiedFrom = $this->normalizeTimestampFilter($filters['modified_from'] ?? null);
        $modifiedTo = $this->normalizeTimestampFilter($filters['modified_to'] ?? null);
        $pathPrefix = $this->normalizePathPrefixFilter($filters['path_prefix'] ?? null);

        return [
            'categories' => $categories,
            'extensions' => $extensions,
            'modified_from' => $modifiedFrom,
            'modified_to' => $modifiedTo,
            'path_prefix' => $pathPrefix,
        ];
    }

    /**
     * Normalize an optional storage-key prefix used to scope file/note browse to a
     * single drive (e.g. `users/alice` or `groups/team`). Surrounding slashes are
     * stripped; an empty value disables the filter.
     */
    private function normalizePathPrefixFilter(mixed $value): ?string
    {
        if (! is_string($value)) {
            return null;
        }
        $trimmed = trim(trim($value), '/');

        return $trimmed === '' ? null : $trimmed;
    }

    private function normalizeTimestampFilter(mixed $value): ?int
    {
        if (is_int($value)) {
            return max(0, $value);
        }
        if (is_string($value)) {
            $parsed = strtotime($value);
            if (is_int($parsed) && $parsed >= 0) {
                return $parsed;
            }
        }

        return null;
    }

    /**
     * @param  list<string>  $tokens
     */
    private function snippetForTokens(string $body, array $tokens): ?string
    {
        $trimmed = trim($body);
        if ($trimmed === '') {
            return null;
        }

        $lower = mb_strtolower($trimmed);
        foreach ($tokens as $token) {
            $pos = mb_strpos($lower, mb_strtolower($token));
            if ($pos === false) {
                continue;
            }
            $start = max(0, $pos - 60);
            $snippet = mb_substr($trimmed, $start, 160);

            return trim(($start > 0 ? '... ' : '').$snippet.(mb_strlen($trimmed) > $start + 160 ? ' ...' : ''));
        }

        return mb_substr($trimmed, 0, 160);
    }

    private function downloadName(string $name, string $extension): string
    {
        $trimmed = trim($name);
        if ($trimmed === '') {
            return 'record.'.$extension;
        }
        if (str_contains($trimmed, '.')) {
            return $trimmed;
        }

        return $trimmed.'.'.$extension;
    }

    /**
     * The filters as the answer echoes them: camelCase, times as ISO strings
     * (#3139). The old snake_case names with Unix seconds go along for one
     * release (#3146 removes them).
     *
     * @param  array{categories: list<string>, extensions: list<string>, modified_from: int|null, modified_to: int|null, path_prefix: string|null}  $filters
     * @return array<string, mixed>
     */
    private static function presentFilters(array $filters): array
    {
        return [
            'categories' => $filters['categories'],
            'extensions' => $filters['extensions'],
            'modifiedFrom' => $filters['modified_from'] === null ? null : IsoTime::fromUnix($filters['modified_from']),
            'modifiedTo' => $filters['modified_to'] === null ? null : IsoTime::fromUnix($filters['modified_to']),
            'pathPrefix' => $filters['path_prefix'],
            'modified_from' => $filters['modified_from'],
            'modified_to' => $filters['modified_to'],
            'path_prefix' => $filters['path_prefix'],
        ];
    }
}
