<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Services\Federation\Provider\ProviderSettings;

/**
 * FederationProvider (#3232): this workspace as an identity provider for other workspaces, one
 * record with the id `singleton`. The switch is off by default; an empty origin list allows no
 * client metadata fetch (Epic #2569, Q1).
 */
final class FederationProviderType implements FederationType
{
    public const ID = 'singleton';

    public function __construct(private readonly ProviderSettings $settings) {}

    public function name(): string
    {
        return 'FederationProvider';
    }

    public function records(): array
    {
        return [[
            'id' => self::ID,
            'enabled' => $this->settings->isEnabled(),
            'allowedOrigins' => $this->settings->allowedOrigins(),
            'issuer' => $this->settings->issuer(),
        ]];
    }

    public function filterConditions(): array
    {
        return [];
    }

    public function idSetProperties(): array
    {
        return [];
    }
}
