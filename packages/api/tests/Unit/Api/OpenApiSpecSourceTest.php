<?php

declare(strict_types=1);

namespace Tests\Unit\Api;

use App\Services\Api\OpenApiSpecSource;
use PHPUnit\Framework\TestCase;

/**
 * One merge of openapi.json and openapi/schemas/** for every reader (#3082).
 */
final class OpenApiSpecSourceTest extends TestCase
{
    private string $dir;

    protected function setUp(): void
    {
        parent::setUp();
        $this->dir = sys_get_temp_dir().'/wgw-openapi-'.bin2hex(random_bytes(6));
        mkdir($this->dir.'/schemas/b', 0777, true);
        mkdir($this->dir.'/schemas/a', 0777, true);
        $this->write('openapi.json', '{"openapi":"3.1.0","paths":{},"components":{"schemas":{}}}');
    }

    protected function tearDown(): void
    {
        exec('rm -rf '.escapeshellarg($this->dir));
        parent::tearDown();
    }

    public function test_it_merges_every_modular_schema_in_path_order(): void
    {
        $this->write('schemas/b/second.json', '{"Second":{"type":"string"}}');
        $this->write('schemas/a/first.json', '{"First":{"type":"object"},"Any":{}}');
        $this->write('schemas/a/notes.txt', 'not a schema');

        $schemas = (new OpenApiSpecSource($this->dir))->load()['components']['schemas'];

        $this->assertSame(['First', 'Any', 'Second'], array_keys($schemas));
    }

    public function test_an_empty_schema_stays_an_object_in_the_served_document(): void
    {
        $this->write('schemas/a/any.json', '{"Any":{"not":{}}}');

        $json = json_encode((new OpenApiSpecSource($this->dir))->document());

        $this->assertStringContainsString('"Any":{"not":{}}', (string) $json);
    }

    public function test_a_schema_name_in_two_files_throws(): void
    {
        $this->write('schemas/a/one.json', '{"Task":{"type":"object"}}');
        $this->write('schemas/b/two.json', '{"Task":{"type":"string"}}');

        $this->expectExceptionMessage('Duplicate schema name "Task" in schemas/a/one.json and schemas/b/two.json');
        (new OpenApiSpecSource($this->dir))->load();
    }

    public function test_a_schema_left_in_openapi_json_throws(): void
    {
        $this->write('openapi.json', '{"openapi":"3.1.0","paths":{},"components":{"schemas":{"Task":{}}}}');

        $this->expectExceptionMessage('Schemas belong in openapi/schemas/**, not in openapi.json: Task');
        (new OpenApiSpecSource($this->dir))->load();
    }

    public function test_a_missing_document_throws(): void
    {
        unlink($this->dir.'/openapi.json');

        $this->expectExceptionMessage('OpenAPI file is missing');
        (new OpenApiSpecSource($this->dir))->load();
    }

    public function test_a_schema_file_that_is_not_an_object_throws(): void
    {
        $this->write('schemas/a/list.json', '[1, 2]');

        $this->expectExceptionMessage('OpenAPI file is not a JSON object');
        (new OpenApiSpecSource($this->dir))->load();
    }

    public function test_without_a_schemas_folder_there_are_no_schemas(): void
    {
        exec('rm -rf '.escapeshellarg($this->dir.'/schemas'));

        $this->assertSame([], (new OpenApiSpecSource($this->dir))->load()['components']['schemas']);
    }

    private function write(string $relative, string $content): void
    {
        file_put_contents($this->dir.'/'.$relative, $content);
    }
}
