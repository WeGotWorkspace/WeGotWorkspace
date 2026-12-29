<?php

declare(strict_types=1);

namespace App\Services\Api;

use App\Services\Installer\InstallerWebBase;
use App\Support\AppVersion;

final class OpenApiDocumentService
{
    public function __construct(private readonly AppVersion $version) {}

    /**
     * The document `/api/openapi.json` serves: the contract source with its
     * modular schemas, this server's base URL, and the release in `info.version`
     * so a client can tell two servers' documents apart.
     */
    public function build(string $webBase): \stdClass
    {
        $spec = OpenApiSpecSource::forApi()->document();
        $spec->info ??= new \stdClass;
        $spec->info->version = $this->version->current();

        return $this->withServerUrl($spec, InstallerWebBase::url($webBase, '/api/v1'));
    }

    private function withServerUrl(\stdClass $spec, string $serverUrl): \stdClass
    {
        $servers = [];
        foreach (is_array($spec->servers ?? null) ? $spec->servers : [] as $server) {
            if (! $server instanceof \stdClass) {
                continue;
            }
            $url = (string) ($server->url ?? '');
            if ($url === '__SERVER_URL__' || $url === '/api/v1' || $url === '') {
                $server->url = $serverUrl;
            }
            $servers[] = $server;
        }
        $spec->servers = $servers !== [] ? $servers : [(object) ['url' => $serverUrl]];

        return $spec;
    }
}
