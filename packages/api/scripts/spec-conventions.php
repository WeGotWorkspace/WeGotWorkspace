#!/usr/bin/env php
<?php

declare(strict_types=1);

/**
 * Counts what breaks the OpenAPI conventions per rule (#3084), or rewrites
 * the baseline that tests/Architecture/SpecConventionsTest.php holds the
 * contract to.
 *
 *   php scripts/spec-conventions.php                    counts per rule
 *   php scripts/spec-conventions.php --list             every break
 *   php scripts/spec-conventions.php --write-baseline   after fixing breaks: shrink the baseline
 */

require dirname(__DIR__).'/vendor/autoload.php';

use App\Services\Api\OpenApiSpecSource;
use Tests\Support\Contract\SpecConventions;

$args = array_slice($argv ?? [], 1);
$conventions = new SpecConventions((new OpenApiSpecSource(dirname(__DIR__).'/openapi'))->load());
$violations = $conventions->violations();

if (in_array('--write-baseline', $args, true)) {
    file_put_contents(SpecConventions::BASELINE, json_encode($violations, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES)."\n");
    printf("Wrote %s\n", SpecConventions::BASELINE);
}

foreach ($violations as $rule => $keys) {
    printf("%-20s %4d\n", $rule, count($keys));
    if (in_array('--list', $args, true)) {
        foreach ($keys as $key) {
            echo "    {$key}\n";
        }
    }
}
printf("%-20s %4d  (counted, not enforced)\n", 'undescribed props', $conventions->undescribedProperties());
