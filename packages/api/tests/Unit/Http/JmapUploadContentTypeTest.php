<?php

declare(strict_types=1);

namespace Tests\Unit\Http;

use App\Http\Support\JmapUploadContentType;
use Illuminate\Http\Request;
use PHPUnit\Framework\TestCase;

final class JmapUploadContentTypeTest extends TestCase
{
    public function test_a_json_typed_upload_is_hidden_from_the_json_preparse(): void
    {
        foreach (['application/json', 'application/ld+json; charset=utf-8'] as $type) {
            $server = JmapUploadContentType::mask([
                'REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/v1/jmap/upload/bob?x=1', 'CONTENT_TYPE' => $type,
            ]);

            $this->assertSame('application/octet-stream', $server['CONTENT_TYPE']);
            $this->assertSame($type, $server[JmapUploadContentType::SERVER_KEY]);
        }
    }

    public function test_a_json_typed_checkpoint_upload_is_hidden_from_the_json_preparse(): void
    {
        $server = JmapUploadContentType::mask([
            'REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/v1/files/versions/checkpoints', 'CONTENT_TYPE' => 'application/json',
        ]);
        $this->assertSame('application/octet-stream', $server['CONTENT_TYPE']);

        $request = Request::createFromBase(\Symfony\Component\HttpFoundation\Request::create(
            '/api/v1/files/versions/checkpoints', 'POST', [], [], [], $server, '{"a":1}',
        ));
        $this->assertSame([], $request->request->all());
        $this->assertFalse($request->isJson());
        $this->assertSame('{"a":1}', $request->getContent());

        // Only these two routes: the versions list and look-alike paths keep their type.
        foreach (['/api/v1/files/versions', '/files/versions/checkpoints', '/api/v1/files/versions/checkpoints/x'] as $uri) {
            $other = ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => $uri, 'CONTENT_TYPE' => 'application/json'];
            $this->assertSame($other, JmapUploadContentType::mask($other), $uri);
        }
    }

    public function test_other_requests_are_left_alone(): void
    {
        $other = ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/v1/jmap', 'CONTENT_TYPE' => 'application/json'];
        $this->assertSame($other, JmapUploadContentType::mask($other));

        $plain = ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/v1/jmap/upload/bob', 'CONTENT_TYPE' => 'text/plain'];
        $this->assertSame($plain, JmapUploadContentType::mask($plain));
    }
}
