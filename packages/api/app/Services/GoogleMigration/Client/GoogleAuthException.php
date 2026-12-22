<?php

declare(strict_types=1);

namespace App\Services\GoogleMigration\Client;

/** A token request Google refused, e.g. unauthorized_client when a scope is not delegated. */
final class GoogleAuthException extends \RuntimeException
{
    public function __construct(public readonly string $errorCode, string $message)
    {
        parent::__construct($message);
    }
}
