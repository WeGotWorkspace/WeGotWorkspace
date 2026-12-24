<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Admin;

use App\Exceptions\ApiHttpException;
use App\Services\Federation\Provider\OriginNormalizer;
use App\Services\Federation\Provider\ProviderSettings;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * Outgoing federation switch and allowed host origins (Epic #2569, Q1).
 * Off by default; an empty list allows no client metadata fetch.
 */
final class FederationProviderController
{
    public function __construct(private ProviderSettings $settings) {}

    public function show(): JsonResponse
    {
        return response()->json($this->body());
    }

    public function update(Request $request): JsonResponse
    {
        $enabled = $request->input('enabled');
        $origins = $request->input('allowed_origins');
        if ($enabled === null && $origins === null) {
            throw new ApiHttpException(400, 'Send enabled and/or allowed_origins.', 'bad_request');
        }
        if ($enabled !== null && ! is_bool($enabled)) {
            throw new ApiHttpException(400, 'enabled must be true or false.', 'bad_request');
        }
        $normalized = null;
        if ($origins !== null) {
            $normalized = $this->normalizeOrigins($origins);
        }
        if ($normalized !== null) {
            $this->settings->setAllowedOrigins($normalized);
        }
        if ($enabled !== null) {
            $this->settings->setEnabled($enabled);
        }

        return response()->json($this->body());
    }

    /**
     * @return list<string>
     */
    private function normalizeOrigins(mixed $origins): array
    {
        if (! is_array($origins) || ! array_is_list($origins) || count($origins) > ProviderSettings::MAX_ALLOWED_ORIGINS) {
            throw new ApiHttpException(400, 'allowed_origins must be a list of at most '.ProviderSettings::MAX_ALLOWED_ORIGINS.' origins.', 'bad_request');
        }
        $out = [];
        foreach ($origins as $origin) {
            $normalized = is_string($origin) ? OriginNormalizer::normalize($origin, OriginNormalizer::loopbackHttpAllowed()) : null;
            if ($normalized === null) {
                throw new ApiHttpException(400, 'Every allowed origin must be an https address without a path, like https://work.example.', 'bad_request');
            }
            $out[] = $normalized;
        }

        return array_values(array_unique($out));
    }

    /**
     * @return array{enabled: bool, allowed_origins: list<string>, issuer: string}
     */
    private function body(): array
    {
        return [
            'enabled' => $this->settings->isEnabled(),
            'allowed_origins' => $this->settings->allowedOrigins(),
            'issuer' => $this->settings->issuer(),
        ];
    }
}
