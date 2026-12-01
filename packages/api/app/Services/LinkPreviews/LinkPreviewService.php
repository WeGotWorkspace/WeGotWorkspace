<?php

declare(strict_types=1);

namespace App\Services\LinkPreviews;

use App\Exceptions\ApiHttpException;
use App\Http\RateLimiting\WgwApiRateLimiters;
use App\Models\AppSetting;
use App\Models\LinkPreviewImage;
use App\Services\Settings\SettingKeys;
use App\Support\Net\HostNormalizer;
use App\Support\Net\SafeFetchException;
use App\Support\Net\SafeFetchOptions;
use App\Support\Net\SafeFetchResponse;
use App\Support\Net\SsrfSafeHttpFetcher;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Str;

/**
 * Previews of outside links pasted into Meet chat (#2492).
 *
 * The server fetches the page once through {@see SsrfSafeHttpFetcher}, keeps
 * plain text plus a local copy of the image and site icon, and issues a
 * preview id that only this user can embed in a message for one hour.
 * Readers never contact the outside site.
 *
 * Cache keys:
 * - `link-preview:url:{sha256(normalized url)}`: the fetch result, 6 h for a
 *   preview or a permanent miss, 5 min for a temporary failure
 * - `link-preview:issued:{username}:{id}`: one issued preview, 1 h
 */
final class LinkPreviewService
{
    public const ISSUED_TTL_SECONDS = 3600;

    public const RESULT_TTL_SECONDS = 6 * 3600;

    public const TEMPORARY_MISS_TTL_SECONDS = 300;

    public const MAX_URL_LENGTH = 2048;

    public const MAX_PREVIEWS_PER_MESSAGE = 3;

    private const PAGE_MAX_BYTES = 512 * 1024;

    private const MAX_REDIRECTS = 3;

    private const TIMEOUT_SECONDS = 6;

    private const CONNECT_TIMEOUT_SECONDS = 3;

    private const USER_AGENT = 'WeGotWorkspace-LinkPreview/1';

    private const PAGE_ACCEPT = 'text/html,application/xhtml+xml';

    private const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/x-icon;q=0.9';

    private const ULID_PATTERN = '/^[0-9A-HJKMNP-TV-Z]{26}$/';

    public function __construct(
        private readonly SsrfSafeHttpFetcher $fetcher,
        private readonly LinkPreviewHtmlParser $parser,
        private readonly LinkPreviewImageStore $images,
        private readonly LinkPreviewOwnHosts $ownHosts,
    ) {}

    public static function enabled(): bool
    {
        return filter_var(
            AppSetting::getValue(SettingKeys::LINK_PREVIEWS_EXTERNAL_ENABLED, true),
            FILTER_VALIDATE_BOOLEAN,
        );
    }

    /**
     * POST /link-previews.
     *
     * @return array<string, mixed> the issued preview (contract: LinkPreview)
     */
    public function create(string $username, string $url, ?string $requestHost): array
    {
        if (! self::enabled()) {
            throw new ApiHttpException(404, 'Not found.', 'not_found');
        }
        WgwApiRateLimiters::consumeLinkPreview($username);

        $url = trim($url);
        $normalized = strlen($url) <= self::MAX_URL_LENGTH ? LinkPreviewUrls::normalize($url) : null;
        if ($normalized === null || LinkPreviewUrls::hasTokenLikeQueryKey($normalized)) {
            throw self::noPreview();
        }
        $ownHosts = $this->ownHosts->hosts($requestHost);
        if (in_array(self::hostOf($normalized), $ownHosts, true)) {
            throw self::noPreview();
        }

        $snapshot = $this->snapshot($normalized, $ownHosts);
        if ($snapshot === null) {
            throw self::noPreview();
        }

        // The URL as pasted, never the final URL: the body match needs it.
        $preview = ['id' => (string) Str::ulid(), 'url' => $url, ...$snapshot];
        Cache::put(self::issuedKey($username, $preview['id']), $preview, self::ISSUED_TTL_SECONDS);

        return $preview;
    }

    /**
     * The previews this user was issued, in the order asked, unknown,
     * expired, foreign and malformed ids dropped.
     *
     * @param  list<string>  $ids
     * @return list<array<string, mixed>>
     */
    public function resolveIssued(string $username, array $ids): array
    {
        $previews = [];
        foreach ($ids as $id) {
            if (preg_match(self::ULID_PATTERN, $id) !== 1) {
                continue;
            }
            $preview = Cache::get(self::issuedKey($username, $id));
            if (is_array($preview) && is_string($preview['url'] ?? null) && is_string($preview['title'] ?? null)) {
                $previews[] = $preview;
            }
        }

        return $previews;
    }

    /**
     * A sent message embeds these previews: their images count as used.
     *
     * @param  list<array<string, mixed>>  $previews
     */
    public function markImagesUsed(array $previews): void
    {
        $ids = [];
        foreach ($previews as $preview) {
            foreach (['image', 'icon'] as $field) {
                $id = is_array($preview[$field] ?? null) ? ($preview[$field]['id'] ?? null) : null;
                if (is_string($id)) {
                    $ids[] = $id;
                }
            }
        }
        $this->images->touch($ids);
    }

    public static function issuedKey(string $username, string $id): string
    {
        return 'link-preview:issued:'.$username.':'.$id;
    }

    public static function urlKey(string $normalizedUrl): string
    {
        return 'link-preview:url:'.hash('sha256', $normalizedUrl);
    }

    /**
     * @param  list<string>  $ownHosts
     * @return array<string, mixed>|null
     */
    private function snapshot(string $normalized, array $ownHosts): ?array
    {
        $key = self::urlKey($normalized);
        $cached = Cache::get($key);
        if (is_array($cached)) {
            $preview = $cached['preview'] ?? null;

            return is_array($preview) ? $this->withoutPrunedImages($preview) : null;
        }

        [$preview, $ttl] = $this->fetchSnapshot($normalized, $ownHosts);
        Cache::put($key, $preview !== null ? ['preview' => $preview] : ['miss' => true], $ttl);

        return $preview;
    }

    /**
     * @param  list<string>  $ownHosts
     * @return array{0: array<string, mixed>|null, 1: int} the snapshot (or a miss) and how long to cache it
     */
    private function fetchSnapshot(string $url, array $ownHosts): array
    {
        try {
            $response = $this->fetcher->fetch($url, $this->options($ownHosts, self::PAGE_ACCEPT, self::PAGE_MAX_BYTES, true));
        } catch (SafeFetchException $exception) {
            return [null, $exception->reason === SafeFetchException::TRANSPORT
                ? self::TEMPORARY_MISS_TTL_SECONDS
                : self::RESULT_TTL_SECONDS];
        }

        if ($response->status === 429 || $response->status >= 500) {
            return [null, self::TEMPORARY_MISS_TTL_SECONDS];
        }
        if (! $response->successful() || ! self::isHtml($response)) {
            return [null, self::RESULT_TTL_SECONDS];
        }

        $parsed = $this->parser->parse($response->body, $response->header('Content-Type'), $response->url);
        if ($parsed === null) {
            return [null, self::RESULT_TTL_SECONDS];
        }

        $snapshot = ['title' => $parsed['title']];
        if ($parsed['description'] !== null) {
            $snapshot['description'] = $parsed['description'];
        }
        $snapshot['siteName'] = $parsed['siteName'] ?? self::hostOf($response->url);
        $image = $parsed['imageUrl'] !== null
            ? $this->storeRemoteImage($parsed['imageUrl'], LinkPreviewImageStore::KIND_IMAGE, $ownHosts)
            : null;
        if ($image !== null) {
            $snapshot['image'] = $image;
        }
        $icon = $this->icon($parsed['iconUrls'], $ownHosts);
        if ($icon !== null) {
            $snapshot['icon'] = ['id' => $icon['id']];
        }

        return [$snapshot, self::RESULT_TTL_SECONDS];
    }

    /**
     * One request at most: the first candidate whose URL passes the checks.
     *
     * @param  list<string>  $candidates
     * @param  list<string>  $ownHosts
     * @return array{id: string, width: int, height: int}|null
     */
    private function icon(array $candidates, array $ownHosts): ?array
    {
        foreach ($candidates as $candidate) {
            if (LinkPreviewUrls::normalize($candidate) !== null && ! LinkPreviewUrls::hasTokenLikeQueryKey($candidate)) {
                return $this->storeRemoteImage($candidate, LinkPreviewImageStore::KIND_ICON, $ownHosts);
            }
        }

        return null;
    }

    /**
     * @param  list<string>  $ownHosts
     * @return array{id: string, width: int, height: int}|null
     */
    private function storeRemoteImage(string $url, string $kind, array $ownHosts): ?array
    {
        if (LinkPreviewUrls::hasTokenLikeQueryKey($url)) {
            return null;
        }
        $maxBytes = $kind === LinkPreviewImageStore::KIND_ICON
            ? LinkPreviewImageStore::ICON_MAX_BYTES
            : LinkPreviewImageStore::IMAGE_MAX_BYTES;
        try {
            $response = $this->fetcher->fetch($url, $this->options($ownHosts, self::IMAGE_ACCEPT, $maxBytes, false));
        } catch (SafeFetchException) {
            return null;
        }
        if (! $response->successful()) {
            return null;
        }

        return $this->images->store($response->body, $kind);
    }

    /**
     * A cached snapshot can outlive an evicted image; the card then keeps its text.
     *
     * @param  array<string, mixed>  $preview
     * @return array<string, mixed>
     */
    private function withoutPrunedImages(array $preview): array
    {
        foreach (['image', 'icon'] as $field) {
            $id = is_array($preview[$field] ?? null) ? ($preview[$field]['id'] ?? null) : null;
            if (is_string($id) && ! LinkPreviewImage::query()->whereKey($id)->exists()) {
                unset($preview[$field]);
            }
        }

        return $preview;
    }

    /**
     * @param  list<string>  $ownHosts
     */
    private function options(array $ownHosts, string $accept, int $maxBytes, bool $truncate): SafeFetchOptions
    {
        return new SafeFetchOptions(
            maxBytes: $maxBytes,
            maxRedirects: self::MAX_REDIRECTS,
            timeoutSeconds: self::TIMEOUT_SECONDS,
            connectTimeoutSeconds: self::CONNECT_TIMEOUT_SECONDS,
            headers: ['User-Agent' => self::USER_AGENT, 'Accept' => $accept],
            allowedPorts: [80, 443],
            rejectUserInfo: true,
            truncateAtCap: $truncate,
            refuseHost: static fn (string $host): bool => in_array($host, $ownHosts, true),
        );
    }

    private static function isHtml(SafeFetchResponse $response): bool
    {
        $type = strtolower(trim(explode(';', $response->header('Content-Type'))[0]));

        return $type === 'text/html' || $type === 'application/xhtml+xml';
    }

    private static function hostOf(string $url): string
    {
        $host = parse_url($url, PHP_URL_HOST);

        return is_string($host) ? HostNormalizer::normalize($host) : '';
    }

    private static function noPreview(): ApiHttpException
    {
        return new ApiHttpException(422, 'There is no preview for this link.', 'no_preview');
    }
}
