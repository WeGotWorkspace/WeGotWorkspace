<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Exceptions\ApiHttpException;
use App\Services\Federation\Provider\OriginNormalizer;
use App\Services\Federation\Provider\ProviderSettings;
use App\Services\Jmap\Admin\AdminAccess;
use App\Services\Jmap\Admin\AdminSetMethod;
use App\Services\Jmap\Admin\AdminStates;

/**
 * FederationProvider/set (#3232): update `enabled` and `allowedOrigins` of the one record.
 * Origins are normalized; the answer carries the stored list when it differs from the one sent.
 */
final class FederationProviderSetMethod extends AdminSetMethod
{
    public function __construct(
        FederationProviderType $type,
        AdminStates $states,
        AdminAccess $access,
        private readonly ProviderSettings $settings,
    ) {
        parent::__construct($type, $states, $access);
    }

    public static function name(): string
    {
        return 'FederationProvider/set';
    }

    protected function create(string $username, array $object): array
    {
        throw new ApiHttpException(403, 'There is one FederationProvider.', 'singleton');
    }

    protected function destroy(string $username, string $id): void
    {
        throw new ApiHttpException(403, 'There is one FederationProvider.', 'singleton');
    }

    protected function update(string $username, string $id, array $patch): array
    {
        if ($id !== FederationProviderType::ID) {
            throw new ApiHttpException(404, 'FederationProvider not found.', 'not_found');
        }
        self::onlyProperties($patch, ['enabled', 'allowedOrigins']);
        $enabled = $patch['enabled'] ?? null;
        if (array_key_exists('enabled', $patch) && ! is_bool($enabled)) {
            throw new ApiHttpException(400, 'enabled must be true or false.', 'bad_request', ['enabled']);
        }
        $origins = array_key_exists('allowedOrigins', $patch) ? $this->normalizeOrigins($patch['allowedOrigins']) : null;

        if ($origins !== null) {
            $this->settings->setAllowedOrigins($origins);
        }
        if (is_bool($enabled)) {
            $this->settings->setEnabled($enabled);
        }

        return $origins !== null && $origins !== $patch['allowedOrigins'] ? ['allowedOrigins' => $origins] : [];
    }

    /**
     * @return list<string>
     */
    private function normalizeOrigins(mixed $origins): array
    {
        if (! is_array($origins) || ! array_is_list($origins) || count($origins) > ProviderSettings::MAX_ALLOWED_ORIGINS) {
            throw new ApiHttpException(400, 'allowedOrigins must be a list of at most '.ProviderSettings::MAX_ALLOWED_ORIGINS.' origins.', 'bad_request', ['allowedOrigins']);
        }
        $out = [];
        foreach ($origins as $origin) {
            $normalized = is_string($origin) ? OriginNormalizer::normalize($origin, OriginNormalizer::loopbackHttpAllowed()) : null;
            if ($normalized === null) {
                throw new ApiHttpException(400, 'Every allowed origin must be an https address without a path, like https://work.example.', 'bad_request', ['allowedOrigins']);
            }
            $out[] = $normalized;
        }

        return array_values(array_unique($out));
    }
}
