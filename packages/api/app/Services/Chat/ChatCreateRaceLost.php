<?php

declare(strict_types=1);

namespace App\Services\Chat;

use App\Models\CalendarObject;

/**
 * Thrown inside the create transaction when the message insert failed on the unique key: it
 * aborts the transaction (undoing the grants). When another request stored the same message id
 * first, that winner is returned instead; otherwise the original failure is rethrown.
 */
final class ChatCreateRaceLost extends \RuntimeException
{
    public function __construct(public readonly ?CalendarObject $winner, public readonly \Throwable $failure)
    {
        parent::__construct($failure->getMessage(), 0, $failure);
    }
}
