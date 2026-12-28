<?php

declare(strict_types=1);

namespace App\Services\Api;

use Illuminate\Filesystem\Filesystem;

/**
 * The OpenAPI document in one piece: `openapi/openapi.json` (paths, responses,
 * security) plus every schema under `openapi/schemas/**` merged into
 * `components.schemas`.
 *
 * Same merge as the TypeScript typegen (packages/openapi-types/scripts/
 * build-openapi-built-json.mjs), so the served document, the contract tests and
 * the frontend types read one set of schemas. Schemas live only in the modular
 * files: a name in two files, or a schema left in `openapi.json`, is an error
 * rather than a silent override (#3082).
 */
final class OpenApiSpecSource
{
    private readonly Filesystem $files;

    /** No facade: test data providers read the contract before the app boots. */
    public function __construct(private readonly string $openApiDir)
    {
        $this->files = new Filesystem;
    }

    public static function forApi(): self
    {
        return new self(base_path('openapi'));
    }

    /**
     * The document as arrays, for code that reads it (tests, lint).
     *
     * @return array<string, mixed>
     */
    public function load(): array
    {
        /** @var array<string, mixed> */
        return json_decode((string) json_encode($this->document(), JSON_THROW_ON_ERROR), true, 512, JSON_THROW_ON_ERROR);
    }

    /**
     * The document as decoded JSON objects, for serving. Arrays would turn an
     * empty schema `{}` (as in `"not": {}`) into `[]`, which is not a schema.
     */
    public function document(): \stdClass
    {
        $spec = $this->readJson($this->openApiDir.'/openapi.json');
        $spec->components ??= new \stdClass;
        $inline = (array) ($spec->components->schemas ?? []);
        if ($inline !== []) {
            throw new \RuntimeException(sprintf(
                'Schemas belong in openapi/schemas/**, not in openapi.json: %s',
                implode(', ', array_keys($inline)),
            ));
        }
        $spec->components->schemas = $this->modularSchemas();

        return $spec;
    }

    /**
     * Every modular schema by name, files in sorted path order.
     */
    public function modularSchemas(): \stdClass
    {
        $schemas = new \stdClass;
        $origin = [];
        foreach ($this->schemaFiles() as $file) {
            $relative = substr($file, strlen($this->openApiDir) + 1);
            foreach (get_object_vars($this->readJson($file)) as $name => $schema) {
                if (isset($origin[$name])) {
                    throw new \RuntimeException(sprintf(
                        'Duplicate schema name "%s" in %s and %s',
                        $name,
                        $origin[$name],
                        $relative,
                    ));
                }
                $origin[$name] = $relative;
                $schemas->{$name} = $schema;
            }
        }

        return $schemas;
    }

    /**
     * @return list<string>
     */
    private function schemaFiles(): array
    {
        $dir = $this->openApiDir.'/schemas';
        if (! $this->files->isDirectory($dir)) {
            return [];
        }
        $files = [];
        foreach ($this->files->allFiles($dir) as $entry) {
            if ($entry->getExtension() === 'json') {
                $files[] = $entry->getPathname();
            }
        }
        // Byte order, like the typegen's localeCompare on ASCII paths.
        sort($files, SORT_STRING);

        return $files;
    }

    private function readJson(string $path): \stdClass
    {
        if (! $this->files->isReadable($path)) {
            throw new \RuntimeException('OpenAPI file is missing: '.$path);
        }
        $decoded = json_decode($this->files->get($path), false);
        if (! $decoded instanceof \stdClass) {
            throw new \RuntimeException('OpenAPI file is not a JSON object: '.$path);
        }

        return $decoded;
    }
}
