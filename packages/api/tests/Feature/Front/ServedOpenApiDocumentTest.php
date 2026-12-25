<?php

declare(strict_types=1);

namespace Tests\Feature\Front;

use App\Support\AppVersion;
use Tests\TestCase;

/**
 * What `/api/openapi.json` serves, read as a client reads it (#3082). The source
 * file test (OpenApiRouteContractTest) cannot see what the server leaves out:
 * the served document once carried 156 `$ref`s to schemas it did not include.
 */
final class ServedOpenApiDocumentTest extends TestCase
{
    public function test_every_reference_in_the_served_document_resolves(): void
    {
        $doc = $this->served();
        $dangling = [];
        foreach ($this->references($doc) as $ref) {
            $target = $doc;
            foreach (explode('/', substr($ref, 2)) as $segment) {
                $segment = str_replace(['~1', '~0'], ['/', '~'], $segment);
                if (! is_object($target) || ! property_exists($target, $segment)) {
                    $dangling[$ref] = true;

                    continue 2;
                }
                $target = $target->{$segment};
            }
        }

        $this->assertSame([], array_keys($dangling), 'References in /api/openapi.json that point at nothing');
    }

    public function test_it_serves_the_modular_schemas(): void
    {
        $schemas = (array) $this->served()->components->schemas;

        // Two that only live under openapi/schemas/**, in different folders.
        $this->assertArrayHasKey('Task', $schemas);
        $this->assertArrayHasKey('JmapSession', $schemas);
        $this->assertGreaterThan(300, count($schemas));
    }

    public function test_an_empty_schema_stays_an_object(): void
    {
        // `{}` means "any value"; decoded as a PHP array it was served as `[]`.
        $body = (string) $this->get('/api/openapi.json')->getContent();

        $this->assertStringNotContainsString('"not":[]', $body);
        $this->assertStringNotContainsString('"schemas":[]', $body);
    }

    public function test_info_version_is_the_release(): void
    {
        $this->assertSame(
            $this->app->make(AppVersion::class)->current(),
            $this->served()->info->version,
        );
    }

    public function test_a_client_revalidates_with_the_entity_tag(): void
    {
        $first = $this->get('/api/openapi.json')->assertOk();
        $etag = (string) $first->headers->get('ETag');
        $this->assertMatchesRegularExpression('/^"[0-9a-f]{64}"$/', $etag);

        $this->get('/api/openapi.json', ['If-None-Match' => $etag])
            ->assertStatus(304)
            ->assertHeader('ETag', $etag);
        $this->get('/api/openapi.json', ['If-None-Match' => '"stale"'])
            ->assertOk();
    }

    private function served(): \stdClass
    {
        $body = (string) $this->get('/api/openapi.json')->assertOk()->getContent();
        $doc = json_decode($body, false, 512, JSON_THROW_ON_ERROR);
        $this->assertInstanceOf(\stdClass::class, $doc);

        return $doc;
    }

    /**
     * @return list<string>
     */
    private function references(mixed $node): array
    {
        $refs = [];
        if (is_object($node)) {
            foreach (get_object_vars($node) as $key => $value) {
                if ($key === '$ref' && is_string($value) && str_starts_with($value, '#/')) {
                    $refs[] = $value;
                } else {
                    $refs = [...$refs, ...$this->references($value)];
                }
            }
        } elseif (is_array($node)) {
            foreach ($node as $value) {
                $refs = [...$refs, ...$this->references($value)];
            }
        }

        return array_values(array_unique($refs));
    }
}
