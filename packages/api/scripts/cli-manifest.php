#!/usr/bin/env php
<?php

declare(strict_types=1);

/**
 * Everything the CLI derives its commands from, as one JSON document (#3088):
 * the OpenAPI contract with its modular schemas, and every JMAP method with the
 * capability it needs plus the per-type CLI hints. `tools/cli-names/lint.mjs`
 * reads it to check that commands get distinct names.
 *
 * Usage: php packages/api/scripts/cli-manifest.php | node tools/cli-names/lint.mjs
 */

require dirname(__DIR__).'/vendor/autoload.php';

use App\Services\Api\OpenApiSpecSource;
use App\Services\Jmap\Capabilities\JmapCliHints;
use App\Services\Jmap\JmapMethodDispatcher;

$methods = [];
foreach (JmapMethodDispatcher::METHODS as $class) {
    $methods[$class::name()] = $class::capability();
}
ksort($methods);

echo json_encode([
    'openapi' => (new OpenApiSpecSource(dirname(__DIR__).'/openapi'))->document(),
    'jmap' => ['methods' => $methods, 'cli' => JmapCliHints::TYPES],
], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR)."\n";
