<?php

declare(strict_types=1);

namespace Tests\Architecture;

use App\Ui\UiStaticServer;
use PHPUnit\Framework\TestCase;

/**
 * Contract: every top-level path in the apps shell router must be on the shell allowlist
 * (`app/Ui/shell-routes.json`), or production falls through to SabreDAV and a hard refresh
 * answers 404 (see /share in #408 / #410, /overview in #2746).
 *
 * The router side of the contract is the Vitest test `wegotworkspace-shell-routes.test.tsx`
 * in packages/apps: it builds the real router and compares it with the same JSON file.
 * This test guards the server side: the file stays a valid list, and the unshipped `/mail`
 * stays off it.
 */
final class SpaShellRouteAllowlistTest extends TestCase
{
    public function test_shell_routes_file_is_a_list_of_unique_absolute_paths(): void
    {
        $prefixes = UiStaticServer::shellRoutePrefixes();

        $this->assertNotEmpty($prefixes);
        $this->assertSame($prefixes, array_values(array_unique($prefixes)), 'shell-routes.json lists a path twice.');
        foreach ($prefixes as $prefix) {
            $this->assertMatchesRegularExpression('#^/[a-z0-9-]*$#', $prefix, 'A shell route is one top-level segment.');
        }
    }

    public function test_unshipped_mail_stays_off_the_allowlist(): void
    {
        // A shell entry would serve the SPA instead of the 302 home redirect from UiStaticFront.
        $this->assertNotContains('/mail', UiStaticServer::spaRoutePrefixes());
    }

    public function test_install_is_served_next_to_the_shell_routes(): void
    {
        $this->assertContains('/install', UiStaticServer::spaRoutePrefixes());
        $this->assertNotContains('/install', UiStaticServer::shellRoutePrefixes());
    }
}
