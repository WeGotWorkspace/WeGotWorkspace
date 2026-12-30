<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Mcp\McpToolCatalog;
use App\Mcp\Servers\WorkspaceServer;
use App\Mcp\Tools\CalendarListTool;
use App\Mcp\Tools\CapabilitiesTool;
use App\Mcp\Tools\DocsSearchTool;
use App\Mcp\Tools\DocsWriteTool;
use App\Mcp\Tools\DriveReadTool;
use App\Mcp\Tools\DriveSearchTool;
use App\Mcp\Tools\DriveShareTool;
use App\Mcp\Tools\DriveWriteTool;
use App\Mcp\Tools\NotesSearchTool;
use App\Mcp\Tools\WgwMcpTool;
use App\Mcp\Tools\WhoamiTool;
use App\Models\McpAuditEvent;
use App\Services\Auth\AdminRoleResolver;
use App\Services\Mcp\McpAuditLogger;
use App\Services\Mcp\McpScopes;
use App\Support\WgwSettings;
use App\Ui\UiStaticServer;
use Illuminate\Contracts\JsonSchema\JsonSchema;
use Illuminate\Support\Facades\Storage;
use Illuminate\Validation\ValidationException;
use Laravel\Mcp\Request;
use Laravel\Mcp\Response;
use Laravel\Passport\Passport;
use Tests\Support\ConfiguresMcp;
use Tests\Support\DriveTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

final class McpToolsTest extends WgwDatabaseTestCase
{
    use ConfiguresMcp;
    use DriveTestFixtures;

    /** Tool names that may declare no OAuth scope. */
    private const SCOPELESS_TOOL_NAMES = ['capabilities'];

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDriveFixtures();
        $this->enableMcp();
        // Users here share with each other; Epic #1915 only lets colleagues share.
        $this->seedSharedTeamForEveryone();
    }

    protected function tearDown(): void
    {
        $this->tearDownDriveFixtures();
        parent::tearDown();
    }

    public function test_whoami_requires_settings_scope_and_is_audited(): void
    {
        $user = $this->mcpUser('bob');
        $client = $this->mcpClient();
        Passport::actingAs($user, [McpScopes::DRIVE], 'api', $client);

        WorkspaceServer::actingAs($user, 'api')
            ->tool(WhoamiTool::class)
            ->assertHasErrors(['Missing OAuth scope: settings']);

        $this->assertSame(1, McpAuditEvent::query()->where('event_type', McpAuditLogger::TOOL_CALL)->where('outcome', 'denied')->count());
    }

    public function test_whoami_returns_username_when_scoped(): void
    {
        $user = $this->mcpUser('bob');
        $client = $this->mcpClient();
        Passport::actingAs($user, [McpScopes::SETTINGS], 'api', $client);

        WorkspaceServer::actingAs($user, 'api')
            ->tool(WhoamiTool::class)
            ->assertOk()
            ->assertSee('bob')
            ->assertSee('mailClient');

        $this->assertSame(1, McpAuditEvent::query()->where('tool', 'whoami')->where('outcome', 'ok')->count());
        $event = McpAuditEvent::query()->where('tool', 'whoami')->first();
        $this->assertNotNull($event);
        $this->assertSame('profile', $event->target);
        $this->assertStringNotContainsString('secret', (string) $event->target);
    }

    public function test_drive_read_enforces_acl(): void
    {
        $bob = $this->mcpUser('bob');
        $this->mcpUser('carol');
        Storage::disk('wgw_files')->put('users/carol/private.txt', 'carol only');
        $client = $this->mcpClient();
        Passport::actingAs($bob, [McpScopes::DRIVE], 'api', $client);

        WorkspaceServer::actingAs($bob, 'api')
            ->tool(DriveReadTool::class, ['path' => '/users/carol/private.txt'])
            ->assertHasErrors(['Access denied for this path.']);
    }

    public function test_drive_read_returns_text_preview_for_own_file(): void
    {
        $bob = $this->mcpUser('bob');
        Storage::disk('wgw_files')->put('users/bob/notes.txt', 'hello from drive');
        $client = $this->mcpClient();
        Passport::actingAs($bob, [McpScopes::DRIVE], 'api', $client);

        WorkspaceServer::actingAs($bob, 'api')
            ->tool(DriveReadTool::class, ['path' => '/users/bob/notes.txt'])
            ->assertOk()
            ->assertSee('hello from drive');
    }

    public function test_catalog_hides_drive_when_files_disabled(): void
    {
        $this->setAppSetting(WgwSettings::FILES_ENABLED, false);
        $tools = app(McpToolCatalog::class)->enabledTools();
        $this->assertNotContains(DriveSearchTool::class, $tools);
        $this->assertNotContains(DriveReadTool::class, $tools);
        $this->assertNotContains(DriveWriteTool::class, $tools);
        $this->assertNotContains(DriveShareTool::class, $tools);
        $this->assertNotContains(DocsSearchTool::class, $tools);
        $this->assertNotContains(DocsWriteTool::class, $tools);
    }

    public function test_hard_refusal_blocks_admin_named_tools(): void
    {
        $user = $this->mcpUser('bob');
        Passport::actingAs($user, McpScopes::ids(), 'api', $this->mcpClient());

        $tool = new class(app(McpAuditLogger::class), app(AdminRoleResolver::class)) extends WgwMcpTool
        {
            protected string $name = 'admin_wipe';

            protected string $description = 'Must never run via MCP.';

            public function schema(JsonSchema $schema): array
            {
                return [];
            }

            protected function requiredScope(): ?string
            {
                return null;
            }

            protected function accessMode(): string
            {
                return 'write';
            }

            protected function target(Request $request): array|string|null
            {
                return 'admin';
            }

            protected function run(Request $request): Response
            {
                return $this->json(['ok' => true]);
            }
        };

        $response = $tool->handle(new Request([]));
        $this->assertTrue($response->isError());
        $this->assertSame('This operation is not available through MCP.', (string) $response->content());
        $this->assertSame(1, McpAuditEvent::query()->where('tool', 'admin_wipe')->where('outcome', 'denied')->count());
    }

    public function test_mcp_is_not_a_spa_shell_prefix(): void
    {
        $this->assertNotContains('/mcp', UiStaticServer::spaRoutePrefixes());
        $this->assertNotContains('/oauth', UiStaticServer::spaRoutePrefixes());
    }

    public function test_calendar_list_accepts_read_scope_or_legacy_alias(): void
    {
        $user = $this->mcpUser('bob');
        $client = $this->mcpClient();
        Passport::actingAs($user, [McpScopes::CALENDAR_READ], 'api', $client);

        WorkspaceServer::actingAs($user, 'api')
            ->tool(CalendarListTool::class)
            ->assertOk();

        Passport::actingAs($user, [McpScopes::CALENDAR], 'api', $client);
        WorkspaceServer::actingAs($user, 'api')
            ->tool(CalendarListTool::class)
            ->assertOk();
    }

    public function test_calendar_list_denies_write_scope_without_read(): void
    {
        $user = $this->mcpUser('bob');
        $client = $this->mcpClient();
        Passport::actingAs($user, [McpScopes::CALENDAR_WRITE], 'api', $client);

        WorkspaceServer::actingAs($user, 'api')
            ->tool(CalendarListTool::class)
            ->assertHasErrors(['Missing OAuth scope: calendar.read']);
    }

    public function test_write_tool_denies_read_scope_and_allows_write_or_legacy(): void
    {
        $user = $this->mcpUser('bob');
        $client = $this->mcpClient();
        $tool = $this->calendarWriteStub();

        Passport::actingAs($user, [McpScopes::CALENDAR_READ], 'api', $client);
        $denied = $tool->handle(new Request([]));
        $this->assertTrue($denied->isError());

        Passport::actingAs($user, [McpScopes::CALENDAR_WRITE], 'api', $client);
        $allowedWrite = $tool->handle(new Request([]));
        $this->assertFalse($allowedWrite->isError());

        Passport::actingAs($user, [McpScopes::CALENDAR], 'api', $client);
        $allowedLegacy = $tool->handle(new Request([]));
        $this->assertFalse($allowedLegacy->isError());
    }

    public function test_notes_search_requires_notes_read_not_docs_read(): void
    {
        $user = $this->mcpUser('bob');
        $client = $this->mcpClient();
        Passport::actingAs($user, [McpScopes::DOCS_READ], 'api', $client);

        WorkspaceServer::actingAs($user, 'api')
            ->tool(NotesSearchTool::class, ['query' => 'hello'])
            ->assertHasErrors(['Missing OAuth scope: notes.read']);

        Passport::actingAs($user, [McpScopes::NOTES_READ], 'api', $client);
        WorkspaceServer::actingAs($user, 'api')
            ->tool(NotesSearchTool::class, ['query' => 'hello'])
            ->assertOk();

        Passport::actingAs($user, [McpScopes::DOCS], 'api', $client);
        WorkspaceServer::actingAs($user, 'api')
            ->tool(NotesSearchTool::class, ['query' => 'hello'])
            ->assertOk();
    }

    public function test_catalog_tool_descriptions_drop_manage_wording(): void
    {
        foreach (app(McpToolCatalog::class)->enabledTools() as $class) {
            $tool = app($class);
            $this->assertStringNotContainsStringIgnoringCase(
                'manage',
                $tool->description(),
                $class,
            );
        }
    }

    public function test_catalog_tools_match_token_scopes(): void
    {
        $expected = $this->expectedCatalogScopes();
        $scopeless = array_keys(array_filter(
            $expected,
            static fn (?string $scope): bool => $scope === null,
        ));
        sort($scopeless);
        $this->assertSame(self::SCOPELESS_TOOL_NAMES, $scopeless);

        $user = $this->mcpUser('bob');
        $client = $this->mcpClient();
        $catalogNames = [];

        foreach (app(McpToolCatalog::class)->enabledTools() as $class) {
            /** @var WgwMcpTool $tool */
            $tool = app($class);
            $name = $tool->name();
            $catalogNames[] = $name;
            $this->assertArrayHasKey($name, $expected, $class);
            $scope = $expected[$name];

            Passport::actingAs($user, [], 'api', $client);
            if ($scope === null) {
                $response = $tool->handle(new Request([]));
                $this->assertFalse($response->isError(), $name);
                $this->assertStringNotContainsString('Missing OAuth scope', (string) $response->content(), $name);
                $this->assertSame(0, $this->deniedToolCalls($name), $name);

                continue;
            }

            $this->assertContains($scope, McpScopes::allRecognizedIds(), $name);
            $denied = $tool->handle(new Request([]));
            $this->assertTrue($denied->isError(), $name);
            $this->assertSame('Missing OAuth scope: '.$scope, (string) $denied->content(), $name);
            $this->assertSame(1, $this->deniedToolCalls($name), $name);

            Passport::actingAs($user, [$scope], 'api', $client);
            $this->assertMappedScopePassesGuard($tool);
        }

        $expectedNames = array_keys($expected);
        sort($expectedNames);
        sort($catalogNames);
        $this->assertSame($expectedNames, $catalogNames);

        $catalogShareTools = array_values(array_filter(
            $catalogNames,
            static fn (string $name): bool => str_ends_with($name, '_share'),
        ));
        $pinnedShareTools = McpScopes::shareToolNames();
        sort($catalogShareTools);
        sort($pinnedShareTools);
        $this->assertSame($catalogShareTools, $pinnedShareTools);
    }

    public function test_capabilities_lists_mcp_tool_names_not_php_classes(): void
    {
        $user = $this->mcpUser('bob');
        $client = $this->mcpClient();
        Passport::actingAs($user, [McpScopes::DRIVE_READ], 'api', $client);

        WorkspaceServer::actingAs($user, 'api')
            ->tool(CapabilitiesTool::class)
            ->assertOk()
            ->assertSee('calendar_list')
            ->assertSee('calendar_event_write')
            ->assertSee('drive_write')
            ->assertSee('task_write')
            ->assertSee('note_write')
            ->assertSee('notes_search')
            ->assertSee('contact_write')
            ->assertSee('docs_write')
            ->assertSee('meet_channel_list')
            ->assertSee('meet_create_scheduled')
            ->assertSee('mailClient')
            ->assertSee('sheets_write')
            ->assertSee('mail_search')
            ->assertSee('mail_send')
            ->assertDontSee('mail_status')
            ->assertDontSee('CalendarListTool');
    }

    public function test_drive_read_accepts_drive_read_scope(): void
    {
        $bob = $this->mcpUser('bob');
        Storage::disk('wgw_files')->put('users/bob/notes.txt', 'hello from drive');
        $client = $this->mcpClient();
        Passport::actingAs($bob, [McpScopes::DRIVE_READ], 'api', $client);

        WorkspaceServer::actingAs($bob, 'api')
            ->tool(DriveReadTool::class, ['path' => '/users/bob/notes.txt'])
            ->assertOk()
            ->assertSee('hello from drive');
    }

    /**
     * Catalog tool name => required scope. Null is only valid for {@see self::SCOPELESS_TOOL_NAMES}.
     *
     * @return array<string, string|null>
     */
    private function expectedCatalogScopes(): array
    {
        return [
            'addressbook_list' => McpScopes::CONTACTS_READ,
            'addressbook_share' => McpScopes::CONTACTS_WRITE,
            'addressbook_write' => McpScopes::CONTACTS_WRITE,
            'calendar_event_write' => McpScopes::CALENDAR_WRITE,
            'calendar_events' => McpScopes::CALENDAR_READ,
            'calendar_list' => McpScopes::CALENDAR_READ,
            'calendar_share' => McpScopes::CALENDAR_WRITE,
            'calendar_write' => McpScopes::CALENDAR_WRITE,
            'capabilities' => null,
            'contact_query' => McpScopes::CONTACTS_READ,
            'contact_write' => McpScopes::CONTACTS_WRITE,
            'contacts_search' => McpScopes::CONTACTS_READ,
            'docs_read' => McpScopes::DOCS_READ,
            'docs_search' => McpScopes::DOCS_READ,
            'docs_share' => McpScopes::DRIVE_SHARE,
            'docs_write' => McpScopes::DOCS_WRITE,
            'drive_list' => McpScopes::DRIVE_READ,
            'drive_read' => McpScopes::DRIVE_READ,
            'drive_search' => McpScopes::DRIVE_READ,
            'drive_share' => McpScopes::DRIVE_SHARE,
            'drive_write' => McpScopes::DRIVE_WRITE,
            'mail_read' => McpScopes::MAIL_READ,
            'mail_search' => McpScopes::MAIL_READ,
            'mail_send' => McpScopes::MAIL_SEND,
            'mailbox_list' => McpScopes::MAIL_READ,
            'meet_channel_list' => McpScopes::MEET_READ,
            'meet_channel_write' => McpScopes::MEET_WRITE,
            'meet_create_scheduled' => McpScopes::MEET_WRITE,
            'meet_message_list' => McpScopes::MEET_READ,
            'meet_message_write' => McpScopes::MEET_WRITE,
            'note_write' => McpScopes::NOTES_WRITE,
            'notebook_list' => McpScopes::NOTES_READ,
            'notebook_share' => McpScopes::NOTES_WRITE,
            'notebook_write' => McpScopes::NOTES_WRITE,
            'notes_query' => McpScopes::NOTES_READ,
            'notes_search' => McpScopes::NOTES_READ,
            'sheets_read' => McpScopes::SHEETS_READ,
            'sheets_search' => McpScopes::SHEETS_READ,
            'sheets_share' => McpScopes::DRIVE_SHARE,
            'sheets_write' => McpScopes::SHEETS_WRITE,
            'task_write' => McpScopes::TASKS_WRITE,
            'tasklist_share' => McpScopes::TASKS_WRITE,
            'tasklist_write' => McpScopes::TASKS_WRITE,
            'tasks_list' => McpScopes::TASKS_READ,
            'whoami' => McpScopes::SETTINGS,
        ];
    }

    /**
     * Empty arguments may fail validation. That is not a scope denial.
     * The scope guard records an audit row with outcome denied.
     */
    private function assertMappedScopePassesGuard(WgwMcpTool $tool): void
    {
        $name = $tool->name();
        $deniedBefore = $this->deniedToolCalls($name);

        try {
            $allowed = $tool->handle(new Request([]));
        } catch (ValidationException $e) {
            $this->assertSame($deniedBefore, $this->deniedToolCalls($name), $name);
            $this->assertStringNotContainsString('Missing OAuth scope', $e->getMessage(), $name);

            return;
        }

        $this->assertSame($deniedBefore, $this->deniedToolCalls($name), $name);
        $this->assertStringNotContainsString('Missing OAuth scope', (string) $allowed->content(), $name);
    }

    private function deniedToolCalls(string $tool): int
    {
        return McpAuditEvent::query()
            ->where('tool', $tool)
            ->where('outcome', 'denied')
            ->count();
    }

    private function calendarWriteStub(): WgwMcpTool
    {
        return new class(app(McpAuditLogger::class), app(AdminRoleResolver::class)) extends WgwMcpTool
        {
            protected string $name = 'calendar_event_write_stub';

            protected string $description = 'Test-only write gate.';

            public function schema(JsonSchema $schema): array
            {
                return [];
            }

            protected function requiredScope(): ?string
            {
                return McpScopes::CALENDAR_WRITE;
            }

            protected function accessMode(): string
            {
                return 'write';
            }

            protected function target(Request $request): array|string|null
            {
                return 'stub';
            }

            protected function run(Request $request): Response
            {
                return $this->json(['ok' => true]);
            }
        };
    }
}
