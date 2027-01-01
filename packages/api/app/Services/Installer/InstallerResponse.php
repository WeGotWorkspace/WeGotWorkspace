<?php

declare(strict_types=1);

namespace App\Services\Installer;

use Illuminate\Support\Str;

/**
 * The installer speaks camelCase (#3139). The wizard keeps its snake_case
 * names inside; this class turns them into the API's names at the edge.
 */
final class InstallerResponse
{
    /**
     * @param  array<string, mixed>  $body  An installer answer: ok, error, error_code, redirect, state.
     * @return array<string, mixed>
     */
    public static function present(array $body): array
    {
        if (isset($body['state']) && is_array($body['state'])) {
            $state = $body['state'];
            foreach (['db', 'data_dir'] as $nested) {
                if (isset($state[$nested]) && is_array($state[$nested])) {
                    $state[$nested] = self::camelCase($state[$nested]);
                }
            }
            $body['state'] = self::camelCase($state);
        }

        return self::camelCase($body);
    }

    /**
     * The payload of an installer action, with camelCase keys turned into the
     * wizard's snake_case ones. A snake_case key is an old name: it is dropped,
     * not read.
     *
     * @param  array<mixed>  $payload
     * @return array<mixed>
     */
    public static function payload(array $payload): array
    {
        foreach ($payload as $key => $value) {
            if (is_string($key) && str_contains($key, '_')) {
                unset($payload[$key]);
            }
        }
        foreach ($payload as $key => $value) {
            if (is_string($key) && preg_match('/[A-Z]/', $key) === 1) {
                $payload[Str::snake($key)] = $value;
                unset($payload[$key]);
            }
        }

        return $payload;
    }

    /**
     * @param  array<mixed>  $fields
     * @return array<mixed>
     */
    private static function camelCase(array $fields): array
    {
        $out = [];
        foreach ($fields as $key => $value) {
            $out[is_string($key) && str_contains($key, '_') ? Str::camel($key) : $key] = $value;
        }

        return $out;
    }
}
