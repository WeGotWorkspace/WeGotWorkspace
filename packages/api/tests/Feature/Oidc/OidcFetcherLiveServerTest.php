<?php

declare(strict_types=1);

namespace Tests\Feature\Oidc;

use App\Services\Oidc\OidcFetcher;
use App\Support\Net\SafeFetchException;
use Tests\Support\FakesOidcProvider;
use Tests\TestCase;

/**
 * T2 against a real socket, because a fake cannot show that the body is cut
 * off while it streams, that a slow body hits the time limit, or that a
 * redirect is not followed. The server is PHP's built-in one on loopback,
 * which the fetcher allows only in `local` and `testing`.
 */
final class OidcFetcherLiveServerTest extends TestCase
{
    use FakesOidcProvider;

    /** @var resource|null */
    private $server;

    private int $port = 0;

    protected function setUp(): void
    {
        parent::setUp();
        $router = sys_get_temp_dir().'/oidc-fetch-router-'.getmypid().'.php';
        file_put_contents($router, <<<'PHP'
<?php
switch (parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH)) {
    case '/ok':
        header('Content-Type: application/json');
        echo '{"ok":true}';
        break;
    case '/redirect':
        http_response_code(302);
        header('Location: /ok');
        break;
    case '/endless':
        header('Content-Type: application/json');
        echo '{"pad":"';
        while (! connection_aborted()) {
            echo str_repeat('x', 4096);
            flush();
            usleep(1000);
        }
        break;
    case '/slow':
        header('Content-Type: application/json');
        echo '{"pad":"';
        for ($i = 0; $i < 30; $i++) {
            echo 'x';
            flush();
            sleep(1);
        }
        break;
}
PHP);
        for ($attempt = 0; $attempt < 20 && $this->server === null; $attempt++) {
            $port = random_int(20000, 60000);
            $probe = @stream_socket_server('tcp://127.0.0.1:'.$port);
            if ($probe === false) {
                continue;
            }
            fclose($probe);
            $process = proc_open(
                [PHP_BINARY, '-S', '127.0.0.1:'.$port, $router],
                [0 => ['pipe', 'r'], 1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']],
                $pipes,
                sys_get_temp_dir(),
                ['PHP_CLI_SERVER_WORKERS' => '4'],
            );
            if (is_resource($process)) {
                $this->server = $process;
                $this->port = $port;
            }
        }
        if ($this->server === null) {
            $this->markTestSkipped('Could not start a loopback test server.');
        }
        for ($i = 0; $i < 50; $i++) {
            $socket = @fsockopen('127.0.0.1', $this->port, $errno, $error, 0.1);
            if ($socket !== false) {
                fclose($socket);

                return;
            }
            usleep(100000);
        }
        $this->markTestSkipped('Test server did not start.');
    }

    protected function tearDown(): void
    {
        if (is_resource($this->server)) {
            $status = proc_get_status($this->server);
            if ($status['running']) {
                proc_terminate($this->server);
            }
            proc_close($this->server);
        }
        @unlink(sys_get_temp_dir().'/oidc-fetch-router-'.getmypid().'.php');
        parent::tearDown();
    }

    private function fetch(string $path, int $max = 2048): array
    {
        $origin = 'http://127.0.0.1:'.$this->port;
        $this->bindDns(['127.0.0.1']);

        return app(OidcFetcher::class)->getJson($origin.$path, $origin, $max);
    }

    public function test_a_real_json_answer_is_read(): void
    {
        $this->assertSame(['ok' => true], $this->fetch('/ok'));
    }

    public function test_a_real_redirect_is_not_followed(): void
    {
        try {
            $this->fetch('/redirect');
            $this->fail('Expected a refusal');
        } catch (SafeFetchException $e) {
            $this->assertSame(SafeFetchException::STATUS, $e->reason);
        }
    }

    public function test_an_endless_body_is_cut_off_while_it_streams(): void
    {
        $started = microtime(true);
        try {
            $this->fetch('/endless');
            $this->fail('Expected a refusal');
        } catch (SafeFetchException $e) {
            $this->assertSame(SafeFetchException::TOO_LARGE, $e->reason);
        }
        $this->assertLessThan(3.0, microtime(true) - $started);
    }

    public function test_a_slow_body_hits_the_time_limit(): void
    {
        $started = microtime(true);
        try {
            $this->fetch('/slow');
            $this->fail('Expected a refusal');
        } catch (SafeFetchException $e) {
            $this->assertSame(SafeFetchException::TRANSPORT, $e->reason);
        }
        $this->assertLessThan(8.0, microtime(true) - $started);
    }
}
