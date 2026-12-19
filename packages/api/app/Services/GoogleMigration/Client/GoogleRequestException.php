<?php

declare(strict_types=1);

namespace App\Services\GoogleMigration\Client;

/** A Google API call that failed after retries. The body excerpt never carries a token. */
final class GoogleRequestException extends \RuntimeException
{
    public function __construct(public readonly int $status, string $message)
    {
        parent::__construct($message);
    }
}
