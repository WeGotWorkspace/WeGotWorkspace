<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Http\Requests\Api\V1\NotebookCreateRequest;
use App\Http\Requests\Api\V1\NotebookPatchRequest;
use App\Services\Jmap\JmapAccountStateCodec;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\JmapSetErrors;
use App\Services\Jmap\Methods\Concerns\ValidatesSetArguments;
use App\Services\Notes\NotebookRepository;
use App\Services\Notes\NoteRepository;
use Illuminate\Support\Facades\Validator;

/**
 * Notebook/set over NotebookRepository create/update/delete. Create and update
 * take the properties of the old REST bodies, checked by the same rules; an
 * unknown one is `invalidProperties`. A destroy with `onDestroyRemoveContents`
 * deletes the notes too; with the vendor argument `wgw:moveNotesTo` (a notebook
 * id) they move there first (#673). Without either, a notebook that still has
 * notes is refused with `notebookHasContents`.
 */
final class NotebookSetMethod implements JmapMethodInterface
{
    use ValidatesSetArguments;

    public function __construct(
        private readonly NotebookRepository $notebooks,
        private readonly NoteRepository $notes,
    ) {}

    public static function name(): string
    {
        return 'Notebook/set';
    }

    public static function capability(): string
    {
        return JmapCapabilities::NOTES;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $oldState = JmapAccountStateCodec::compose($this->notes->notebookSyncTokens($username));
        $this->guardIfInState($args, $oldState);
        [$create, $update, $destroy] = $this->setOperations($args);

        $created = [];
        $notCreated = [];
        foreach ($create as $creationId => $payload) {
            if (! is_array($payload)) {
                $notCreated[(string) $creationId] = [
                    'type' => 'invalidProperties',
                    'description' => 'Notebook create entry must be an object.',
                    'properties' => [],
                ];

                continue;
            }
            try {
                self::check($payload, (new NotebookCreateRequest)->rules());
                $created[(string) $creationId] = $this->notebooks->create($username, $payload);
            } catch (ApiHttpException $e) {
                $notCreated[(string) $creationId] = JmapSetErrors::fromApiException($e);
            } catch (\Throwable $e) {
                $notCreated[(string) $creationId] = JmapSetErrors::serverFail($e);
            }
        }

        $updated = [];
        $notUpdated = [];
        foreach ($update as $notebookId => $patch) {
            if (! is_array($patch)) {
                $notUpdated[(string) $notebookId] = [
                    'type' => 'invalidProperties',
                    'description' => 'Notebook update entry must be an object.',
                    'properties' => [],
                ];

                continue;
            }
            try {
                self::check($patch, (new NotebookPatchRequest)->rules());
                $this->notebooks->update($username, (string) $notebookId, $patch);
                $updated[(string) $notebookId] = null;
            } catch (ApiHttpException $e) {
                $notUpdated[(string) $notebookId] = JmapSetErrors::fromApiException($e);
            } catch (\Throwable $e) {
                $notUpdated[(string) $notebookId] = JmapSetErrors::serverFail($e);
            }
        }

        $destroyed = [];
        $notDestroyed = [];
        $destroyOptions = self::destroyOptions($args);
        foreach ($destroy as $notebookId) {
            if (! is_string($notebookId) || $notebookId === '') {
                continue;
            }
            try {
                $this->notebooks->delete($username, $notebookId, $destroyOptions);
                $destroyed[] = $notebookId;
            } catch (ApiHttpException $e) {
                $notDestroyed[$notebookId] = self::setError($e);
            } catch (\Throwable $e) {
                $notDestroyed[$notebookId] = JmapSetErrors::serverFail($e);
            }
        }

        return [
            'accountId' => $username,
            'oldState' => $oldState,
            'newState' => JmapAccountStateCodec::compose($this->notes->notebookSyncTokens($username)),
            'created' => $created,
            'updated' => $updated,
            'destroyed' => $destroyed,
            'notCreated' => $notCreated,
            'notUpdated' => $notUpdated,
            'notDestroyed' => $notDestroyed,
        ];
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private static function destroyOptions(array $args): array
    {
        $remove = ($args['onDestroyRemoveContents'] ?? false) === true;
        $moveTo = $args['wgw:moveNotesTo'] ?? null;
        if ($moveTo === null) {
            return $remove ? ['onDestroyRemoveContents' => true] : [];
        }
        if (! is_string($moveTo) || trim($moveTo) === '') {
            throw new JmapMethodException('invalidArguments', 'wgw:moveNotesTo must be a notebook id.');
        }
        if ($remove) {
            throw new JmapMethodException('invalidArguments', 'Send wgw:moveNotesTo or onDestroyRemoveContents, not both.');
        }

        return ['moveNotesTo' => $moveTo];
    }

    /**
     * @param  array<string, mixed>  $payload
     * @param  array<string, mixed>  $rules
     */
    private static function check(array $payload, array $rules): void
    {
        $known = array_filter(array_keys($rules), static fn (string $key): bool => ! str_contains($key, '.'));
        $unknown = array_values(array_diff(array_map('strval', array_keys($payload)), $known));
        if ($unknown !== []) {
            throw new ApiHttpException(400, 'Unknown or server-set Notebook property.', 'invalidProperties', $unknown);
        }
        // As the REST bodies were read: an empty string counts as null.
        $validator = Validator::make(self::emptyAsNull($payload), $rules);
        if (! $validator->fails()) {
            return;
        }
        $names = [];
        foreach (array_keys($validator->errors()->messages()) as $key) {
            $names[explode('.', (string) $key)[0]] = true;
        }

        throw new ApiHttpException(400, (string) $validator->errors()->first(), 'invalidProperties', array_keys($names));
    }

    /**
     * A UID clash while moving notes out (#673) is its own refusal, not a field problem.
     *
     * @return array<string, mixed>
     */
    private static function setError(ApiHttpException $e): array
    {
        return $e->errorCode() === 'alreadyExists'
            ? ['type' => 'alreadyExists', 'description' => $e->getMessage()]
            : JmapSetErrors::fromApiException($e);
    }

    private static function emptyAsNull(mixed $value): mixed
    {
        if (is_array($value)) {
            return array_map(self::emptyAsNull(...), $value);
        }

        return $value === '' ? null : $value;
    }
}
