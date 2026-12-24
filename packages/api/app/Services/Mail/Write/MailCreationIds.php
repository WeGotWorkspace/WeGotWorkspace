<?php

declare(strict_types=1);

namespace App\Services\Mail\Write;

/**
 * Creation ids of one JMAP request (RFC 8620 §5.3): an Email created as
 * `#draft` in Email/set can be named `#draft` by EmailSubmission/set later in
 * the same request. Scoped to the request.
 */
final class MailCreationIds
{
    /** @var array<string, string> creation id => server id */
    private array $ids = [];

    /** Creation ids live for one request (RFC 8620 3.3). */
    public function forget(): void
    {
        $this->ids = [];
    }

    public function remember(string $creationId, string $id): void
    {
        $this->ids[$creationId] = $id;
    }

    /** `#x` → the id created as `x`; any other value unchanged; null when `#x` is unknown. */
    public function resolve(mixed $id): ?string
    {
        if (! is_string($id)) {
            return null;
        }
        if (! str_starts_with($id, '#')) {
            return $id;
        }

        return $this->ids[substr($id, 1)] ?? null;
    }
}
