<?php

declare(strict_types=1);

namespace App\Services\Collab\Log;

use App\Exceptions\ApiHttpException;
use App\Exceptions\RealtimeApiException;
use App\Exceptions\RendersApiError;
use RuntimeException;

/**
 * A refusal of the collab log routes (#2446) as RFC 9457 problem details.
 * `code` is the stable machine code; `error` repeats it, because the shared
 * collab client reads `error` first (#3085 phase 1 keeps it). Extension
 * members ride beside them (`epoch`, `archived` on `epoch_changed`).
 *
 * The log routes also send the refusals they share with today's collab save
 * (`412`, `428`, `external_write`, `not_found`) through {@see from()}, so
 * every answer of a log route has one shape.
 */
final class CollabLogProblem extends RuntimeException implements RendersApiError
{
    public const CONTENT_TYPE = 'application/problem+json';

    private const TITLES = [
        'epoch_changed' => 'The document moved to a newer epoch.',
        'epochs_disabled' => 'Appends and compaction are not enabled on this server.',
        'client_outdated' => 'This document needs a newer app.',
        'epoch_archive_gone' => 'That epoch is no longer kept.',
        'collab_update_too_large' => 'The update is too large for one request.',
        'collab_log_full' => 'The update log is full; fold it first.',
        'collab_base_too_large' => 'The document state is too large.',
        'precondition_failed' => 'The document changed since it was read.',
        'precondition_required' => 'A precondition is required.',
        'external_write' => 'The text changed outside the app.',
    ];

    /**
     * @param  array{epoch?: string, archived?: bool}  $extensions
     */
    public function __construct(
        public readonly int $status,
        public readonly string $problemCode,
        public readonly ?string $detail = null,
        public readonly array $extensions = [],
    ) {
        parent::__construct($problemCode);
    }

    /** The same refusal, from today's collab or text-fields exceptions. */
    public static function from(RealtimeApiException|ApiHttpException $e): self
    {
        if ($e instanceof RealtimeApiException) {
            return new self($e->status, $e->errorCode, $e->detail);
        }
        $code = $e->errorCode() ?? 'error';

        return new self($e->getStatusCode(), $code, $e->getMessage() !== $code ? $e->getMessage() : null);
    }

    public function apiErrorStatus(): int
    {
        return $this->status;
    }

    /** @return array{error: string, code: string, type: string, title: string, status: int, detail?: string, epoch?: string, archived?: bool} */
    public function apiErrorBody(): array
    {
        $members = [
            'type' => 'about:blank',
            'title' => self::TITLES[$this->problemCode] ?? 'The request was refused.',
            'status' => $this->status,
        ];
        if ($this->detail !== null) {
            $members['detail'] = $this->detail;
        }

        return ['error' => $this->problemCode, 'code' => $this->problemCode, ...$members, ...$this->extensions];
    }

    public function apiErrorHeaders(): array
    {
        return ['Content-Type' => self::CONTENT_TYPE];
    }
}
