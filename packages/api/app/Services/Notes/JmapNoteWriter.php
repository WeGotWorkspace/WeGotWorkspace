<?php

declare(strict_types=1);

namespace App\Services\Notes;

use App\Exceptions\ApiHttpException;
use App\Http\Requests\Api\V1\NoteCreateRequest;
use App\Http\Requests\Api\V1\NotePatchRequest;
use App\Services\Jmap\JmapSetErrors;
use Illuminate\Support\Facades\Validator;
use Illuminate\Support\Str;

/**
 * Note/set writes. Each one is the create, patch or delete of
 * {@see NoteRepository}, so the VJOURNAL write path stays one path (archive
 * guard, tag rules, move, push wake).
 *
 * The properties are checked against the same rules as the old REST bodies;
 * an unknown or server-set property is `invalidProperties`. `starred` is the
 * caller's own star and never writes the note, so a view-only sharee can star.
 *
 * The etag from the vendor `wgw:ifMatch` argument is the If-Match of that one
 * write, checked on the locked row; a stale one gives the SetError
 * `wgw:etagMismatch` with the current `wgw:etag`. An update that changes a
 * field needs one (without it the refusal is the same `wgw:etagMismatch`);
 * a destroy without one is unguarded. An `etag` inside the
 * update patch is still read as the same guard (the first Note/set shape).
 *
 * A create with a UUID `uid` is idempotent: a retry (the offline outbox after
 * a lost response, a second tab) gets the note the first create made in
 * `created`, not a second one.
 */
final class JmapNoteWriter
{
    private const STARRED = ['starred' => ['sometimes', 'boolean']];

    public function __construct(private readonly NoteRepository $notes) {}

    /**
     * @param  array<string, mixed>  $note
     * @return array{0: array<string, mixed>|null, 1: array<string, mixed>|null} created note, or SetError
     */
    public function create(string $username, array $note): array
    {
        return $this->attempt($username, null, function () use ($username, $note): array {
            $fields = self::checked($note, (new NoteCreateRequest)->rules() + self::STARRED);
            unset($fields['starred']);
            $created = $this->createOnce($username, $fields);
            $this->applyStarred($username, (string) $created['id'], $note);

            return $this->notes->show($username, (string) $created['id']);
        });
    }

    /**
     * @param  array<string, mixed>  $patch
     * @return array{0: array<string, mixed>|null, 1: array<string, mixed>|null} null entry, or SetError
     */
    public function update(string $username, string $noteId, array $patch, ?string $ifMatch): array
    {
        return $this->attempt($username, $noteId, function () use ($username, $noteId, $patch, $ifMatch): ?array {
            $legacyEtag = is_string($patch['etag'] ?? null) && $patch['etag'] !== '' ? $patch['etag'] : null;
            unset($patch['etag']);
            $fields = self::checked($patch, self::patchRules() + self::STARRED);
            unset($fields['starred']);
            if ($fields !== []) {
                $this->notes->patch($username, $noteId, $fields, $ifMatch ?? $legacyEtag, requirePrecondition: true);
            }
            $this->applyStarred($username, $noteId, $patch);

            return null;
        });
    }

    /**
     * @return array<string, mixed>|null SetError, or null when destroyed
     */
    public function destroy(string $username, string $noteId, ?string $ifMatch): ?array
    {
        return $this->attempt($username, $noteId, function () use ($username, $noteId, $ifMatch): array {
            $this->notes->delete($username, $noteId, $ifMatch, requirePrecondition: false);

            return [];
        })[1];
    }

    /**
     * @param  array<string, mixed>  $fields
     * @return array<string, mixed>
     */
    private function createOnce(string $username, array $fields): array
    {
        $uid = is_string($fields['uid'] ?? null) && Str::isUuid($fields['uid']) ? $fields['uid'] : null;
        $notebookId = is_string($fields['notebookId'] ?? null) ? $fields['notebookId'] : '';
        $existing = $uid !== null ? $this->notes->existingCreateForRetry($username, $uid, $notebookId) : null;
        if ($existing !== null) {
            return $existing;
        }
        try {
            return $this->notes->create($username, $fields);
        } catch (ApiHttpException $e) {
            // Two retries raced: the loser still gets the note the winner made.
            $existing = $uid !== null && $e->errorCode() === 'alreadyExists'
                ? $this->notes->existingCreateForRetry($username, $uid, $notebookId)
                : null;
            if ($existing === null) {
                throw $e;
            }

            return $existing;
        }
    }

    /**
     * @param  array<string, mixed>  $payload
     */
    private function applyStarred(string $username, string $noteId, array $payload): void
    {
        if (($payload['starred'] ?? null) === true) {
            $this->notes->star($username, $noteId);
        } elseif (($payload['starred'] ?? null) === false) {
            $this->notes->unstar($username, $noteId);
        }
    }

    /**
     * The REST PATCH rules; the Yjs state is not a Note property (#2446).
     *
     * @return array<string, mixed>
     */
    private static function patchRules(): array
    {
        return (new NotePatchRequest)->rules();
    }

    /**
     * @param  array<string, mixed>  $payload
     * @param  array<string, mixed>  $rules
     * @return array<string, mixed> the payload's known properties
     */
    private static function checked(array $payload, array $rules): array
    {
        $known = array_filter(array_keys($rules), static fn (string $key): bool => ! str_contains($key, '.'));
        $unknown = array_values(array_diff(array_map('strval', array_keys($payload)), $known));
        if ($unknown !== []) {
            throw self::invalid($unknown, 'Unknown or server-set Note property.');
        }
        // As the REST bodies were read: an empty string counts as null.
        $validator = Validator::make(self::emptyAsNull($payload), $rules);
        if ($validator->fails()) {
            $names = [];
            foreach (array_keys($validator->errors()->messages()) as $key) {
                $names[explode('.', (string) $key)[0]] = true;
            }

            throw self::invalid(array_keys($names), (string) $validator->errors()->first());
        }

        return $payload;
    }

    /**
     * @param  list<string>  $properties
     */
    private static function invalid(array $properties, string $message): ApiHttpException
    {
        return new ApiHttpException(400, $message, 'invalidProperties', $properties);
    }

    /**
     * @template T
     *
     * @param  callable(): T  $write
     * @return array{0: T|null, 1: array<string, mixed>|null}
     */
    private function attempt(string $username, ?string $noteId, callable $write): array
    {
        try {
            return [$write(), null];
        } catch (ApiHttpException $e) {
            return [null, $this->setError($e, $username, $noteId)];
        } catch (\Throwable $e) {
            return [null, JmapSetErrors::serverFail($e)];
        }
    }

    /**
     * @return array<string, mixed>
     */
    private function setError(ApiHttpException $e, string $username, ?string $noteId): array
    {
        if ($e->getStatusCode() === 412 && $noteId !== null) {
            return [
                'type' => 'wgw:etagMismatch',
                'description' => 'The note changed since the etag in wgw:ifMatch.',
                'wgw:etag' => $this->currentEtag($username, $noteId),
            ];
        }

        return match ($e->errorCode()) {
            // #1535: an archived note takes no changes until it is restored.
            NoteArchiveGuard::ERROR => ['type' => 'wgw:noteArchived', 'description' => $e->getMessage()],
            // A UID another note holds (an import, a move): not a field problem.
            'alreadyExists' => ['type' => 'alreadyExists', 'description' => $e->getMessage()],
            default => JmapSetErrors::fromApiException($e),
        };
    }

    private function currentEtag(string $username, string $noteId): ?string
    {
        try {
            $etag = $this->notes->show($username, $noteId)['etag'] ?? null;
        } catch (ApiHttpException) {
            return null;
        }

        return is_string($etag) ? $etag : null;
    }

    private static function emptyAsNull(mixed $value): mixed
    {
        if (is_array($value)) {
            return array_map(self::emptyAsNull(...), $value);
        }

        return $value === '' ? null : $value;
    }
}
