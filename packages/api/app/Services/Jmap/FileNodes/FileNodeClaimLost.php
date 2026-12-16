<?php

declare(strict_types=1);

namespace App\Services\Jmap\FileNodes;

/**
 * Another writer took the row between a destroy's claim and its removal. Stays
 * inside {@see FileNodeDestroyer}, which answers with the SetError it carries.
 */
final class FileNodeClaimLost extends \RuntimeException
{
    public function __construct(public readonly FileNodeSetError $error)
    {
        parent::__construct($error->getMessage(), 0, $error);
    }
}
