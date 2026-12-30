<?php

declare(strict_types=1);

namespace App\Services\Jmap;

use App\Exceptions\ApiHttpException;
use App\Services\VObject\VObjectPayloadGuard;

/**
 * Maps service-layer exceptions onto the RFC 8620 §5.3 SetError vocabulary
 * (plus draft-ietf-jmap-calendars' calendarHasEvent). Anything outside the
 * recognized vocabulary degrades to serverFail rather than inventing types
 * (spec §7).
 */
final class JmapSetErrors
{
    /**
     * @return array<string, mixed>
     */
    public static function fromApiException(ApiHttpException $e): array
    {
        if (VObjectPayloadGuard::isPayloadBoundError($e)) {
            return [
                'type' => 'tooLarge',
                'description' => $e->getMessage(),
            ];
        }

        $type = match ($e->errorCode()) {
            'not_found' => 'notFound',
            'bad_request', 'invalidProperties' => 'invalidProperties',
            'forbidden', 'team_admin_only', 'project_item' => 'forbidden',
            // #1535: an archived note does not change until it is restored.
            'note_archived' => 'forbidden',
            'stateMismatch', 'precondition_failed' => 'stateMismatch',
            // draft-ietf-jmap-calendars Calendar/set destroy without onDestroyRemoveEvents.
            'calendarHasContents' => 'calendarHasEvent',
            // draft-ietf-jmap-tasks-07 TaskList/set destroy without onDestroyRemoveTasks.
            'taskListHasContents' => 'taskListHasTask',
            // RFC 9610 AddressBook/set destroy without onDestroyRemoveContents.
            'addressBookHasContents' => 'addressBookHasContents',
            'notebookHasContents' => 'notebookHasContents',
            // Unknown/foreign media blobId (ContactMediaBlobResolver) — a
            // client-input problem, not a server failure.
            'invalid_blob' => 'invalidProperties',
            'alreadyExists' => 'invalidProperties',
            // RFC 8620 §5.3: a PatchObject pointer that does not resolve.
            'invalidPatch' => 'invalidPatch',
            // Chat reactions: a refused emoji or too many on one message.
            'invalid_emoji', 'too_many_reactions' => 'invalidProperties',
            // A spent rate budget: the same 429 REST answers.
            'throttled', 'rate_limited' => 'rateLimit',
            'insufficient_storage' => 'overQuota',
            default => 'serverFail',
        };

        $shape = [
            'type' => $type,
            'description' => $e->getMessage(),
        ];
        if ($type === 'invalidProperties') {
            // A duplicate UID names `uid` (the exception carries it); other
            // duplicates (collection ids) keep naming `id`.
            $shape['properties'] = $e->errorCode() === 'alreadyExists' && $e->invalidProperties() === []
                ? ['id']
                : $e->invalidProperties();
        }

        return $shape;
    }

    /**
     * Normalizes a legacy REST SetError shape (snake_case types such as
     * `not_found` / `serverError`, produced by services that catch their own
     * exceptions, e.g. ContactCardSetService::errorShape()) to the RFC 8620
     * §5.3 vocabulary. The REST wire format is untouched — this runs only in
     * envelope adapters (parity-gaps: legacy shapes normalize at the adapter
     * layer).
     *
     * @param  array<string, mixed>  $shape
     * @return array<string, mixed>
     */
    public static function fromLegacyShape(array $shape): array
    {
        $legacyType = is_string($shape['type'] ?? null) ? $shape['type'] : 'serverFail';
        $description = is_string($shape['description'] ?? null) ? $shape['description'] : '';

        if ($legacyType === VObjectPayloadGuard::ERROR_PAYLOAD_TOO_LARGE
            || $legacyType === VObjectPayloadGuard::ERROR_PAYLOAD_TOO_COMPLEX
            || $legacyType === 'tooLarge') {
            return [
                'type' => 'tooLarge',
                'description' => $description,
            ];
        }

        $type = match ($legacyType) {
            'not_found', 'notFound' => 'notFound',
            // invalid_blob: unknown/foreign media blobId — client input, not
            // a server failure (spec.md edge case: "never a 500").
            'bad_request', 'invalidProperties', 'alreadyExists', 'invalid_blob' => 'invalidProperties',
            'forbidden' => 'forbidden',
            'stateMismatch', 'precondition_failed' => 'stateMismatch',
            'addressBookHasContents' => 'addressBookHasContents',
            default => 'serverFail',
        };

        if ($type === 'serverFail' && ! config('app.debug')) {
            // Same sanitization as serverFail(): legacy shapes carry raw
            // Throwable messages that must not leak internals on the wire.
            $description = 'An unexpected error occurred.';
        }

        $normalized = ['type' => $type, 'description' => $description];
        if ($type === 'invalidProperties') {
            $properties = $shape['properties'] ?? [];
            $normalized['properties'] = is_array($properties) ? array_values(array_filter($properties, is_string(...))) : [];
        }

        return $normalized;
    }

    /**
     * Unexpected internal failure, shaped for both the method-level `error`
     * invocation and the per-item SetError buckets. The raw exception message
     * is logged but kept off the wire outside debug mode — internals (SQL,
     * file paths) must not leak into responses.
     *
     * @return array<string, mixed>
     */
    public static function serverFail(\Throwable $e): array
    {
        report($e);

        return [
            'type' => 'serverFail',
            'description' => config('app.debug') ? $e->getMessage() : 'An unexpected error occurred.',
        ];
    }
}
