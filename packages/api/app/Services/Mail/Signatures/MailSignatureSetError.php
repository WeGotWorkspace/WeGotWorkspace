<?php

declare(strict_types=1);

namespace App\Services\Mail\Signatures;

/** A refused create, update or destroy of a `MailSignature`, as its JMAP SetError. */
final class MailSignatureSetError extends \RuntimeException
{
    /** @param  list<string>  $properties */
    public function __construct(public readonly string $type, string $description, public readonly array $properties = [])
    {
        parent::__construct($description);
    }

    /** @return array<string, mixed> */
    public function toSetError(): array
    {
        $error = ['type' => $this->type, 'description' => $this->getMessage()];
        if ($this->properties !== []) {
            $error['properties'] = $this->properties;
        }

        return $error;
    }
}
