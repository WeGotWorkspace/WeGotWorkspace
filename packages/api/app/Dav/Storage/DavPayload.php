<?php

declare(strict_types=1);

namespace App\Dav\Storage;

use Illuminate\Contracts\Database\Eloquent\CastsAttributes;
use Illuminate\Database\Eloquent\Model;

/**
 * Eloquent side of the storage seam (#3037): `calendardata` and `carddata`
 * pass through the DavPayloadCodec on every model read and write.
 *
 * @implements CastsAttributes<string|null, string|null>
 */
final class DavPayload implements CastsAttributes
{
    /**
     * @param  array<string, mixed>  $attributes
     */
    public function get(Model $model, string $key, mixed $value, array $attributes): ?string
    {
        if ($value === null) {
            return null;
        }
        if (is_resource($value)) {
            $value = (string) stream_get_contents($value);
        }

        return self::codec()->load(is_string($value) ? $value : (string) $value);
    }

    /**
     * @param  array<string, mixed>  $attributes
     */
    public function set(Model $model, string $key, mixed $value, array $attributes): ?string
    {
        if ($value === null) {
            return null;
        }

        return self::codec()->store($value);
    }

    public static function codec(): DavPayloadCodec
    {
        return app(DavPayloadCodec::class);
    }
}
