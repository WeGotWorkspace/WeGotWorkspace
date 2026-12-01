<?php

declare(strict_types=1);

namespace App\Services\LinkPreviews;

use App\Models\AppSetting;
use App\Services\Settings\SettingKeys;
use App\Support\Net\HostNormalizer;

/**
 * The hosts that are this instance (#2492): the host of the stored base URI
 * when it is an absolute URL, the APP_URL host and the host of the current
 * request. A pasted Drive or Docs link to one of them is never fetched, on
 * the first hop or after a redirect. There is deliberately no IP-overlap
 * rule: on shared hosting or behind a CDN our addresses also serve
 * unrelated sites.
 */
final class LinkPreviewOwnHosts
{
    /**
     * @return list<string> normalized with {@see HostNormalizer}
     */
    public function hosts(?string $requestHost): array
    {
        $hosts = [];
        foreach ([$this->baseUriHost(), $this->hostOf((string) config('app.url')), $requestHost] as $host) {
            if (! is_string($host)) {
                continue;
            }
            $normalized = HostNormalizer::normalize($this->withoutPort($host));
            if ($normalized !== '') {
                $hosts[$normalized] = $normalized;
            }
        }

        return array_values($hosts);
    }

    private function baseUriHost(): ?string
    {
        try {
            $stored = AppSetting::getValue(SettingKeys::BASE_URI, null);
        } catch (\Throwable) {
            return null;
        }

        return is_string($stored) ? $this->hostOf($stored) : null;
    }

    private function hostOf(string $url): ?string
    {
        $host = parse_url(trim($url), PHP_URL_HOST);

        return is_string($host) && $host !== '' ? $host : null;
    }

    /**
     * A request host may carry `:port`; an IPv6 literal keeps its brackets.
     */
    private function withoutPort(string $host): string
    {
        $host = trim($host);
        if (str_starts_with($host, '[')) {
            $end = strpos($host, ']');

            return $end === false ? $host : substr($host, 0, $end + 1);
        }

        return substr_count($host, ':') === 1 ? explode(':', $host, 2)[0] : $host;
    }
}
