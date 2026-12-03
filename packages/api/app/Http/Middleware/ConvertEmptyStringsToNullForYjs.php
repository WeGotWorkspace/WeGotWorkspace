<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use Illuminate\Foundation\Http\Middleware\ConvertEmptyStringsToNull;

/** Same key-byte allowance as {@see TrimStringsForYjs}. */
final class ConvertEmptyStringsToNullForYjs extends ConvertEmptyStringsToNull
{
    protected $maxKeyBytes = 64 * 1024 * 1024;
}
