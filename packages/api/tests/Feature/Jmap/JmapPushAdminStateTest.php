<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Services\Jmap\Admin\AdminSecurityPolicySource;
use App\Services\Jmap\Push\JmapPushStateResolver;
use Tests\Support\AdminOverJmap;
use Tests\Support\AdminTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The admin push types of #3231 (`AdminSettings`, `AdminSecurityPolicy`, `AdminJob`,
 * `AdminBackup`): an instance admin's states are opaque digests that move on a write and stay
 * put without one; a member (`bob`) never gets these types at all. They are left out of the
 * golden timeline (its world has an instance admin) and proved here instead.
 */
final class JmapPushAdminStateTest extends WgwDatabaseTestCase
{
    use AdminOverJmap;
    use AdminTestFixtures;

    private const TYPES = ['AdminSettings', 'AdminSecurityPolicy', 'AdminJob', 'AdminBackup'];

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAdminFixtures();
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_only_an_admin_has_the_types_and_their_states_are_opaque_and_stable(): void
    {
        $resolver = app(JmapPushStateResolver::class);
        foreach (self::TYPES as $type) {
            $this->assertNotContains($type, $resolver->enabledTypes(null, 'bob'), $type);
            $this->assertContains($type, $resolver->enabledTypes(null, 'alice'), $type);
        }

        $first = $this->states();
        $this->assertSame($first, $this->states(), 'No write, no change.');
        foreach ($first as $type => $state) {
            $this->assertMatchesRegularExpression('/^[0-9a-f]{16}$/', $state, $type);
            $this->assertStringNotContainsString('alice', $state);
        }
    }

    public function test_each_write_moves_its_own_type_only(): void
    {
        $token = $this->adminBearerToken();

        $this->assertMoves('AdminSettings', fn () => $this->assertNull(
            $this->saveAdminSettings($token, ['rtc_stun_url' => 'stun:stun.example.test:3478']),
        ));
        $this->assertMoves('AdminSecurityPolicy', fn () => $this->assertNull(
            $this->adminSingletonUpdate($token, 'AdminSecurityPolicy', ['graceDays' => 21]),
        ));
        $this->assertMoves('AdminJob', function (): void {
            file_put_contents($this->dataDir().'/updates/process.log', "[x] one\n");
        });
        $this->assertMoves('AdminBackup', function (): void {
            $zip = new \ZipArchive;
            $zip->open($this->dataDir().'/updates/backup/backup-1.0.0-to-1.1.0.zip', \ZipArchive::CREATE);
            $zip->addFromString('db.sqlite', 'data');
            $zip->close();
        });
    }

    public function test_a_legacy_backup_directory_moves_the_backup_state_without_being_walked(): void
    {
        $before = $this->states();
        mkdir($this->dataDir().'/updates/backup/backup-1.1.0-to-1.2.0');
        $after = $this->states();

        $this->assertNotSame($before['AdminBackup'], $after['AdminBackup']);
        $this->assertSame($before['AdminSecurityPolicy'], $after['AdminSecurityPolicy']);
    }

    public function test_a_security_policy_write_moves_its_state_and_the_state_matches_get(): void
    {
        $token = $this->adminBearerToken();
        $before = $this->states()['AdminSecurityPolicy'];
        $this->assertNull($this->adminSingletonUpdate($token, 'AdminSecurityPolicy', ['graceDays' => 14]));

        $after = $this->states()['AdminSecurityPolicy'];
        $this->assertNotSame($before, $after);
        $this->assertSame($after, app(AdminSecurityPolicySource::class)->state());
    }

    private function assertMoves(string $type, callable $write): void
    {
        $before = $this->states();
        $write();
        $after = $this->states();

        $this->assertNotSame($before[$type], $after[$type], "$type should move");
        foreach (array_diff(self::TYPES, [$type]) as $other) {
            $this->assertSame($before[$other], $after[$other], "$other should stay when $type moves");
        }
    }

    /**
     * @return array<string, string>
     */
    private function states(): array
    {
        $resolved = app(JmapPushStateResolver::class)->resolve('alice', self::TYPES)['states'];

        return array_map(static fn (array $entry): string => (string) $entry['state'], $resolved);
    }

    private function dataDir(): string
    {
        return (fn () => $this->adminDataDir)->call($this);
    }
}
