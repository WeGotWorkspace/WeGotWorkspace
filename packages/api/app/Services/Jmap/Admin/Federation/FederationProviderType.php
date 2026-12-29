<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Services\Federation\Provider\ProviderSettings;
use App\Services\Jmap\Admin\AdminType;

/**
 * FederationProvider (#3232): this workspace as an identity provider for other workspaces, one
 * record with the id `singleton`. The switch is off by default; an empty origin list allows no
 * client metadata fetch (Epic #2569, Q1).
 */
final class FederationProviderType implements AdminType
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
}
