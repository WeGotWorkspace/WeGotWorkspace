<?php

namespace Tests;

use Illuminate\Foundation\Testing\TestCase as BaseTestCase;
use Illuminate\Http\Request;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;
use Tests\Support\Contract\ContractRecorder;
use Tests\Support\Drive\DriveSharesOverJmap;
use Tests\Support\ProblemAssertions;
use Tests\Support\WgwInstallFixture;

abstract class TestCase extends BaseTestCase
{
    use DriveSharesOverJmap;

    /** HTTP calls this test made, to spot one made while another ran. */
    private int $httpCalls = 0;

    protected function setUp(): void
    {
        parent::setUp();
        ProblemAssertions::register();
    }

    /**
     * Every HTTP call a test makes, so the contract checks see it (#3083).
     *
     * @param  array<mixed>  $parameters
     * @param  array<mixed>  $cookies
     * @param  array<mixed>  $files
     * @param  array<mixed>  $server
     * @param  string|null  $content
     * @return TestResponse<Response>
     */
    public function call($method, $uri, $parameters = [], $cookies = [], $files = [], $server = [], $content = null)
    {
        $callNumber = ++$this->httpCalls;
        $response = parent::call($method, $uri, $parameters, $cookies, $files, $server, $content);
        // A call made while this one ran (a test hook that interleaves a second
        // request) leaves its own request bound, so this response cannot be
        // matched to its route. The nested call was checked itself.
        $request = $this->app?->bound('request') ? $this->app->make('request') : null;
        if ($request instanceof Request && $this->httpCalls === $callNumber) {
            ContractRecorder::check($request, $response->baseResponse);
        }

        return $response;
    }

    protected function tearDown(): void
    {
        if ($this->app) {
            $this->beforeApplicationDestroyed(static function (): void {
                WgwInstallFixture::resetInstallEnv();
            });
        }

        parent::tearDown();

        WgwInstallFixture::resetInstallEnvAfterApplication();
        // TrustHosts writes a process-wide host list. A production-env test
        // leaves it set, and later tests then reject every other Host.
        Request::setTrustedHosts([]);
        // SabreWebdavFront copies Authorization into $_SERVER for CGI hosting.
        // PHPUnit keeps that for the next test in the same process.
        unset(
            $_SERVER['HTTP_AUTHORIZATION'],
            $_SERVER['REDIRECT_HTTP_AUTHORIZATION'],
            $_SERVER['PHP_AUTH_USER'],
            $_SERVER['PHP_AUTH_PW'],
        );
    }
}
