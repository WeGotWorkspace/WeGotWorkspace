<?php

declare(strict_types=1);

namespace App\Services\Jmap;

use App\Exceptions\ApiHttpException;
use Illuminate\Support\Facades\Validator;

/**
 * Runs a REST FormRequest's rules over one /set entry, so a JMAP write is
 * checked exactly like the REST write it replaces. A failure is the same
 * 400 `invalidProperties` REST would answer; {@see JmapSetErrors} turns it
 * into a SetError naming the top-level properties that failed.
 */
final class JmapPayloadValidator
{
    /**
     * @param  array<string, mixed>  $payload
     * @param  array<string, mixed>  $rules
     * @return array<string, mixed> the validated input, like FormRequest::validated()
     */
    public static function validate(array $payload, array $rules): array
    {
        $validator = Validator::make($payload, $rules);
        if ($validator->fails()) {
            $properties = [];
            foreach (array_keys($validator->errors()->messages()) as $key) {
                $properties[explode('.', (string) $key)[0]] = true;
            }

            throw new ApiHttpException(
                400,
                (string) $validator->errors()->first(),
                'invalidProperties',
                array_keys($properties),
            );
        }

        /** @var array<string, mixed> */
        return $validator->validated();
    }

    /**
     * Refuses properties outside `$allowed` (RFC 8620 §5.3: an unknown or
     * server-set property in a create or update is `invalidProperties`).
     *
     * @param  array<string, mixed>  $payload
     * @param  list<string>  $allowed
     */
    public static function assertOnly(array $payload, array $allowed): void
    {
        $unknown = array_values(array_diff(array_map('strval', array_keys($payload)), $allowed));
        if ($unknown !== []) {
            throw new ApiHttpException(400, 'Unknown or read-only properties.', 'invalidProperties', $unknown);
        }
    }
}
