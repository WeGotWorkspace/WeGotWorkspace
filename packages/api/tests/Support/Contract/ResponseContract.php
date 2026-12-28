<?php

declare(strict_types=1);

namespace Tests\Support\Contract;

use App\Services\Api\OpenApiSpecSource;
use Opis\JsonSchema\Errors\ErrorFormatter;
use Opis\JsonSchema\Exceptions\SchemaException;
use Opis\JsonSchema\Validator;

/**
 * Checks one API response against the OpenAPI document (#3083): is the status
 * documented for the operation, and does a JSON body match the schema the
 * contract gives for that status. OpenAPI 3.1 schemas are JSON Schema 2020-12,
 * which opis/json-schema validates, `$ref`s into components included.
 */
final class ResponseContract
{
    private const string DOCUMENT_URI = 'https://contract.wgw.test/openapi.json';

    private static ?self $instance = null;

    private readonly Validator $validator;

    private function __construct(private readonly \stdClass $document)
    {
        $this->validator = new Validator;
        $this->validator->setMaxErrors(3);
        $this->validator->resolver()?->registerRaw($document, self::DOCUMENT_URI);
    }

    public static function shared(): self
    {
        return self::$instance ??= new self(
            (new OpenApiSpecSource(dirname(__DIR__, 3).'/openapi'))->document(),
        );
    }

    public function hasOperation(string $method, string $path): bool
    {
        return $this->operation($method, $path) !== null;
    }

    /**
     * Null when the response matches; otherwise why not, in one line.
     */
    public function mismatch(string $method, string $path, int $status, string $contentType, string $body): ?string
    {
        $operation = $this->operation($method, $path);
        if ($operation === null) {
            return null;
        }
        $responses = $operation->responses ?? new \stdClass;
        $key = property_exists($responses, (string) $status) ? (string) $status
            : (property_exists($responses, intdiv($status, 100).'XX') ? intdiv($status, 100).'XX'
                : (property_exists($responses, 'default') ? 'default' : null));
        if ($key === null) {
            return 'status '.$status.' is not documented';
        }
        $response = $this->deref($responses->{$key});
        $mediaType = strtolower(trim(explode(';', $contentType)[0]));
        if (! $this->isJson($mediaType)) {
            return null;
        }
        $content = $response->content ?? null;
        if (! $content instanceof \stdClass) {
            return $body === '' ? null : 'a JSON body where the contract documents none';
        }
        $documented = property_exists($content, $mediaType) ? $mediaType
            : (property_exists($content, 'application/json') ? 'application/json' : null);
        if ($documented === null || ! isset($content->{$documented}->schema)) {
            return null;
        }

        try {
            $data = json_decode($body, false, 512, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            return 'the body is not JSON';
        }
        $pointer = $this->responsePointer($method, $path, $key, $documented);
        // Percent-encoded: opis reads a raw `{taskId}` in a $ref as a URI template.
        $ref = self::DOCUMENT_URI.'#'.str_replace(['%', '{', '}'], ['%25', '%7B', '%7D'], $pointer);
        try {
            $result = $this->validator->validate($data, (object) ['$ref' => $ref]);
        } catch (SchemaException $e) {
            return 'the contract schema cannot be used: '.$e->getMessage();
        }
        if ($result->isValid()) {
            return null;
        }
        $messages = [];
        foreach ((new ErrorFormatter)->format($result->error(), false) as $where => $message) {
            $messages[] = ($where === '' ? '/' : $where).': '.$message;
        }

        return implode('; ', array_slice($messages, 0, 3));
    }

    private function operation(string $method, string $path): ?\stdClass
    {
        $item = $this->document->paths->{$path} ?? null;
        $operation = $item instanceof \stdClass ? ($item->{strtolower($method)} ?? null) : null;

        return $operation instanceof \stdClass ? $operation : null;
    }

    private function responsePointer(string $method, string $path, string $status, string $mediaType): string
    {
        $response = $this->operation($method, $path)?->responses->{$status};
        $base = $response instanceof \stdClass && isset($response->{'$ref'})
            ? substr((string) $response->{'$ref'}, 1)
            : '/paths/'.self::escape($path).'/'.strtolower($method).'/responses/'.self::escape($status);

        return $base.'/content/'.self::escape($mediaType).'/schema';
    }

    private function deref(mixed $node): \stdClass
    {
        for ($hops = 0; $node instanceof \stdClass && isset($node->{'$ref'}) && $hops < 5; $hops++) {
            $target = $this->document;
            foreach (explode('/', substr((string) $node->{'$ref'}, 2)) as $segment) {
                $target = $target->{str_replace(['~1', '~0'], ['/', '~'], $segment)} ?? null;
            }
            $node = $target;
        }

        return $node instanceof \stdClass ? $node : new \stdClass;
    }

    private function isJson(string $mediaType): bool
    {
        return $mediaType === 'application/json' || str_ends_with($mediaType, '+json');
    }

    private static function escape(string $segment): string
    {
        return str_replace(['~', '/'], ['~0', '~1'], $segment);
    }
}
