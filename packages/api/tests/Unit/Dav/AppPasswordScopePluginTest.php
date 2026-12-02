<?php

declare(strict_types=1);

namespace Tests\Unit\Dav;

use App\Dav\Auth\RequestAppPasswordScope;
use App\Dav\Server\AppPasswordScopePlugin;
use App\Services\Auth\AppPasswordScope;
use PHPUnit\Framework\TestCase;
use Sabre\DAV\Auth\Plugin as AuthPlugin;
use Sabre\DAV\Exception\Forbidden;
use Sabre\HTTP\Request;
use Sabre\HTTP\Response;

/**
 * "Not set" is never "all" (#2511): someone signed in whose scope was never recorded
 * gets nothing, so a change that runs the plugin before the password is matched fails closed.
 */
final class AppPasswordScopePluginTest extends TestCase
{
    public function test_a_sign_in_without_a_recorded_scope_is_refused(): void
    {
        $plugin = new AppPasswordScopePlugin($this->signedInAs('principals/bob'), new RequestAppPasswordScope);

        $this->expectException(Forbidden::class);
        $plugin->beforeMethod(new Request('PROPFIND', '/addressbooks/bob/'), new Response);
    }

    public function test_nobody_signed_in_is_left_to_the_auth_plugin(): void
    {
        $plugin = new AppPasswordScopePlugin($this->signedInAs(null), new RequestAppPasswordScope);

        $plugin->beforeMethod(new Request('PROPFIND', '/addressbooks/bob/'), new Response);
        $this->addToAssertionCount(1);
    }

    public function test_an_unscoped_sign_in_passes(): void
    {
        $holder = new RequestAppPasswordScope;
        $holder->set(AppPasswordScope::all());
        $plugin = new AppPasswordScopePlugin($this->signedInAs('principals/bob'), $holder);

        $plugin->beforeMethod(new Request('DELETE', '/calendars/bob/default/'), new Response);
        $this->addToAssertionCount(1);
    }

    private function signedInAs(?string $principal): AuthPlugin
    {
        return new class($principal) extends AuthPlugin
        {
            public function __construct(private readonly ?string $principal) {}

            public function getCurrentPrincipal()
            {
                return $this->principal;
            }
        };
    }
}
