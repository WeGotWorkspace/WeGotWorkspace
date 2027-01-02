<?php

declare(strict_types=1);

namespace App\Services\Versions;

use App\Exceptions\ApiHttpException;
use Illuminate\Support\Carbon;

/**
 * The parsed arguments of JMAP `FileVersion/importCheckpoints`
 * (`CheckpointUploadRequest`). The shape is checked here, before
 * any lock or storage work: 400 for a malformed body, 422
 * `too_many_checkpoints` past {@see VersionLimits::CHECKPOINT_MAX_PER_REQUEST}.
 * Scripts are only checked for type here; {@see EditScript::apply} checks
 * them strictly against their base.
 */
final readonly class CheckpointBatch
{
    public const ULID = '/^[0-9A-HJKMNP-TV-Z]{26}$/';

    public const SHA256 = '/^[0-9a-f]{64}$/';

    private const NODE_ID = '/^fn-[0-9a-f]{32}$/';

    private const DATE_TIME = '/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/';

    private const TOP_KEYS = ['nodeId', 'baseVersionId', 'baseSha256', 'mergedInto', 'checkpoints'];

    private const CHECKPOINT_KEYS = ['checkpointId', 'clientTime', 'name', 'restoredFrom', 'sha256', 'script', 'blobId'];

    /**
     * @param  list<array{checkpointId: string, clientTime: Carbon, name: string|null, restoredFrom: string|null, sha256: string, script: array<string, mixed>|null, blobId: string|null}>  $checkpoints
     */
    public function __construct(
        public string $nodeId,
        public string $baseVersionId,
        public string $baseSha256,
        public ?string $mergedInto,
        public array $checkpoints,
    ) {}

    public static function parse(string $json): self
    {
        try {
            $body = json_decode($json, true, 64, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            self::bad('The body is not valid JSON.');
        }
        if (! is_array($body) || array_is_list($body) || array_diff(array_keys($body), self::TOP_KEYS) !== []) {
            self::bad('The body is not a checkpoint upload.');
        }
        $nodeId = self::matching($body['nodeId'] ?? null, self::NODE_ID, 'nodeId');
        $baseVersionId = self::matching($body['baseVersionId'] ?? null, self::ULID, 'baseVersionId');
        $baseSha256 = self::matching($body['baseSha256'] ?? null, self::SHA256, 'baseSha256');
        $mergedInto = ($body['mergedInto'] ?? null) === null ? null : self::matching($body['mergedInto'], self::ULID, 'mergedInto');
        $raw = $body['checkpoints'] ?? null;
        if (! is_array($raw) || ! array_is_list($raw) || $raw === []) {
            self::bad('checkpoints must be a non-empty list.');
        }
        if (count($raw) > VersionLimits::CHECKPOINT_MAX_PER_REQUEST) {
            throw new ApiHttpException(422, 'At most '.VersionLimits::CHECKPOINT_MAX_PER_REQUEST.' checkpoints per request.', 'too_many_checkpoints');
        }
        $checkpoints = [];
        $seen = [];
        foreach ($raw as $i => $item) {
            $checkpoint = self::checkpoint($item, $i);
            if (isset($seen[$checkpoint['checkpointId']])) {
                self::bad('checkpoints['.$i.'] repeats a checkpointId.');
            }
            $seen[$checkpoint['checkpointId']] = true;
            $checkpoints[] = $checkpoint;
        }

        return new self($nodeId, $baseVersionId, $baseSha256, $mergedInto, $checkpoints);
    }

    /** @return list<string> */
    public function checkpointIds(): array
    {
        return array_map(static fn (array $c): string => $c['checkpointId'], $this->checkpoints);
    }

    /**
     * @return array{checkpointId: string, clientTime: Carbon, name: string|null, restoredFrom: string|null, sha256: string, script: array<string, mixed>|null, blobId: string|null}
     */
    private static function checkpoint(mixed $item, int $i): array
    {
        $at = 'checkpoints['.$i.']';
        if (! is_array($item) || array_is_list($item) || array_diff(array_keys($item), self::CHECKPOINT_KEYS) !== []) {
            self::bad($at.' is not a checkpoint.');
        }
        $hasScript = array_key_exists('script', $item);
        $hasBlob = array_key_exists('blobId', $item);
        if ($hasScript === $hasBlob) {
            self::bad($at.' needs exactly one of script and blobId.');
        }
        if ($hasScript && (! is_array($item['script']) || array_is_list($item['script']))) {
            self::bad($at.'.script is not an edit script.');
        }
        if ($hasBlob && (! is_string($item['blobId']) || $item['blobId'] === '' || strlen($item['blobId']) > 200)) {
            self::bad($at.'.blobId is not a blob id.');
        }
        $clientTime = self::matching($item['clientTime'] ?? null, self::DATE_TIME, $at.'.clientTime');
        try {
            $time = Carbon::parse($clientTime)->utc();
        } catch (\Throwable) {
            self::bad($at.'.clientTime is not a date-time.');
        }

        return [
            'checkpointId' => self::matching($item['checkpointId'] ?? null, self::ULID, $at.'.checkpointId'),
            'clientTime' => $time,
            'name' => self::name($item['name'] ?? null, $at.'.name'),
            'restoredFrom' => ($item['restoredFrom'] ?? null) === null ? null : self::matching($item['restoredFrom'], self::ULID, $at.'.restoredFrom'),
            'sha256' => self::matching($item['sha256'] ?? null, self::SHA256, $at.'.sha256'),
            'script' => $hasScript ? $item['script'] : null,
            'blobId' => $hasBlob ? $item['blobId'] : null,
        ];
    }

    /** A version name: null, or 1 to {@see VersionLimits::NAME_MAX_CHARS} characters. */
    public static function name(mixed $name, string $field = 'name'): ?string
    {
        if ($name === null) {
            return null;
        }
        if (! is_string($name) || ! mb_check_encoding($name, 'UTF-8')) {
            self::bad($field.' must be a string.');
        }
        $length = mb_strlen($name);
        if ($length < 1 || $length > VersionLimits::NAME_MAX_CHARS || trim($name) === '') {
            self::bad($field.' must be 1 to '.VersionLimits::NAME_MAX_CHARS.' characters.');
        }

        return $name;
    }

    private static function matching(mixed $value, string $pattern, string $field): string
    {
        if (! is_string($value) || preg_match($pattern, $value) !== 1) {
            self::bad($field.' is malformed.');
        }

        return $value;
    }

    private static function bad(string $message): never
    {
        throw new ApiHttpException(400, $message, 'bad_request');
    }
}
