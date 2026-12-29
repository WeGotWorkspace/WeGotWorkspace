<?php

declare(strict_types=1);

namespace App\Exceptions;

use App\Http\Support\ApiProblem;
use App\Services\Rtc\Signaling\RtcSignalingException;
use RuntimeException;

/**
 * Error from the realtime routes (Meet, Collab, Principal presence).
 *
 * The body is problem details like every REST error (#3142): the sentence in
 * `detail` (the code when there is none), the machine code in `code`. For one
 * release it keeps the realtime shape too: the code in `error` (older clients
 * classify on it) and the sentence in `message`.
 *
 * One class for all three domains: a caller that catches it around a domain
 * check (for example `CollabJoinAuthorizer::assertMayJoin`) only ever sees that
 * domain's refusals, because each check throws for its own domain only.
 *
 * It stays a `RuntimeException`, so Laravel still reports it (#1646 keeps
 * logging unchanged; see `.agents/specs/1646-error-shape/plan.md`).
 */
final class RealtimeApiException extends RuntimeException implements RendersApiError
{
    public function __construct(
        public readonly int $status,
        public readonly string $errorCode,
        public readonly ?string $detail = null,
    ) {
        parent::__construct($errorCode);
    }

    /**
     * Rewrap a signaling failure for the HTTP layer.
     */
    public static function fromSignaling(RtcSignalingException $exception): self
    {
        $message = $exception->payload['message'] ?? null;

        return new self(
            $exception->status,
            (string) ($exception->payload['error'] ?? 'signaling_error'),
            is_string($message) ? $message : null,
        );
    }

    public function apiErrorStatus(): int
    {
        return $this->status;
    }

    public function apiErrorBody(): array
    {
        $body = ApiProblem::body($this->status, $this->detail ?? $this->errorCode, $this->errorCode);
        $body['error'] = $this->errorCode;
        if ($this->detail !== null) {
            $body['message'] = $this->detail;
        }

        return $body;
    }

    public function apiErrorHeaders(): array
    {
        return [];
    }
}
