<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use App\Services\Collab\YjsBytes;
use Illuminate\Foundation\Http\Middleware\TrimStrings;

/**
 * Laravel 12.75 caps the cumulative key bytes it walks at 20 MiB. A Yjs state
 * of up to {@see YjsBytes::MAX_BYTES} arrives as a JSON
 * number list, whose indexes alone pass that. The route still refuses the
 * payload with its own 413 `payload_too_large`.
 */
final class TrimStringsForYjs extends TrimStrings
{
    protected $maxKeyBytes = 64 * 1024 * 1024;
}
