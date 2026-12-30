<?php

declare(strict_types=1);

namespace App\Services\Mail\Write;

/** One item of a mail /set call failed: an RFC 8620 §5.3 SetError (#401). */
final class MailSetException extends \RuntimeException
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

    /** @param  list<string>  $properties */
    public static function invalid(string $description, array $properties): self
    {
        return new self('invalidProperties', $description, $properties);
    }
}
