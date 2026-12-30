<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Mcp\McpToolCatalog;
use App\Mcp\Servers\WorkspaceServer;
use App\Mcp\Tools\SheetsReadTool;
use App\Mcp\Tools\SheetsSearchTool;
use App\Mcp\Tools\SheetsShareTool;
use App\Mcp\Tools\SheetsWriteTool;
use App\Services\Mcp\McpScopes;
use App\Support\WgwSettings;
use Illuminate\Support\Facades\Storage;
use Laravel\Passport\Passport;
use Tests\Support\ConfiguresMcp;
use Tests\Support\DriveTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/** Sheets over MCP: the whole YCSV text of a .ycsv file on Drive, like Docs for .md. */
final class McpSheetsToolsTest extends WgwDatabaseTestCase
{
    use ConfiguresMcp;
    use DriveTestFixtures;

    private const YCSV = "---\ncolumns:\n  prijs: {type: number}\n---\nproduct,prijs,aantal,totaal\nAppels,0.45,6,=@prijs*@aantal\n";

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDriveFixtures();
        $this->enableMcp();
    }

    protected function tearDown(): void
    {
        $this->tearDownDriveFixtures();
        parent::tearDown();
    }

    public function test_sheets_write_read_search_and_share_happy_path(): void
    {
        $bob = $this->mcpUser('bob');
        $this->mcpUser('alice');
        $client = $this->mcpClient();
        Passport::actingAs($bob, [McpScopes::SHEETS_READ, McpScopes::SHEETS_WRITE, McpScopes::DRIVE_SHARE], 'api', $client);

        WorkspaceServer::actingAs($bob, 'api')
            ->tool(SheetsWriteTool::class, ['action' => 'create', 'path' => '/users/bob/budget.ycsv', 'text' => self::YCSV])
            ->assertOk()
            ->assertSee('/users/bob/budget.ycsv');
        $this->assertSame(self::YCSV, Storage::disk('wgw_files')->get('users/bob/budget.ycsv'));

        $updated = "product,prijs\nBrood,2.99\n";
        WorkspaceServer::actingAs($bob, 'api')
            ->tool(SheetsWriteTool::class, ['action' => 'update', 'path' => '/users/bob/budget.ycsv', 'text' => $updated])
            ->assertOk();
        $this->assertSame($updated, Storage::disk('wgw_files')->get('users/bob/budget.ycsv'));

        WorkspaceServer::actingAs($bob, 'api')
            ->tool(SheetsReadTool::class, ['path' => '/users/bob/budget.ycsv'])
            ->assertOk()
            ->assertSee('Brood,2.99');

        Storage::disk('wgw_files')->put('users/bob/budget-notes.md', 'not a sheet');
        WorkspaceServer::actingAs($bob, 'api')
            ->tool(SheetsSearchTool::class, ['query' => 'budget'])
            ->assertOk()
            ->assertSee('/users/bob/budget.ycsv')
            ->assertDontSee('budget-notes.md');

        WorkspaceServer::actingAs($bob, 'api')
            ->tool(SheetsShareTool::class, [
                'action' => 'set',
                'path' => '/users/bob/budget.ycsv',
                'kind' => 'member',
                'shareWith' => ['alice' => ['access' => 'view']],
            ])
            ->assertOk()
            ->assertSee('alice');

        WorkspaceServer::actingAs($bob, 'api')
            ->tool(SheetsWriteTool::class, ['action' => 'delete', 'path' => '/users/bob/budget.ycsv'])
            ->assertOk();
        $this->assertFalse(Storage::disk('wgw_files')->exists('users/bob/budget.ycsv'));
    }

    public function test_create_refuses_an_existing_sheet_and_update_a_missing_one(): void
    {
        $bob = $this->mcpUser('bob');
        Storage::disk('wgw_files')->put('users/bob/there.ycsv', "a\n1\n");
        Passport::actingAs($bob, [McpScopes::SHEETS_WRITE], 'api', $this->mcpClient());

        WorkspaceServer::actingAs($bob, 'api')
            ->tool(SheetsWriteTool::class, ['action' => 'create', 'path' => '/users/bob/there.ycsv', 'text' => "b\n2\n"])
            ->assertHasErrors(['A spreadsheet already exists at this path.']);
        WorkspaceServer::actingAs($bob, 'api')
            ->tool(SheetsWriteTool::class, ['action' => 'update', 'path' => '/users/bob/missing.ycsv', 'text' => "b\n2\n"])
            ->assertHasErrors(['Spreadsheet not found.']);
        $this->assertSame("a\n1\n", Storage::disk('wgw_files')->get('users/bob/there.ycsv'));
    }

    public function test_sheets_tools_need_their_own_scopes(): void
    {
        $bob = $this->mcpUser('bob');
        Storage::disk('wgw_files')->put('users/bob/s.ycsv', "a\n1\n");
        $client = $this->mcpClient();

        Passport::actingAs($bob, [McpScopes::SHEETS_READ, McpScopes::DOCS_WRITE, McpScopes::DRIVE_WRITE], 'api', $client);
        WorkspaceServer::actingAs($bob, 'api')
            ->tool(SheetsWriteTool::class, ['action' => 'create', 'path' => '/users/bob/new.ycsv', 'text' => "a\n"])
            ->assertHasErrors(['Missing OAuth scope: sheets.write']);

        Passport::actingAs($bob, [McpScopes::DOCS_READ, McpScopes::DRIVE_READ, McpScopes::DOCS], 'api', $client);
        WorkspaceServer::actingAs($bob, 'api')
            ->tool(SheetsReadTool::class, ['path' => '/users/bob/s.ycsv'])
            ->assertHasErrors(['Missing OAuth scope: sheets.read']);
        WorkspaceServer::actingAs($bob, 'api')
            ->tool(SheetsSearchTool::class, ['query' => 's.ycsv'])
            ->assertHasErrors(['Missing OAuth scope: sheets.read']);

        Passport::actingAs($bob, [McpScopes::SHEETS_WRITE], 'api', $client);
        WorkspaceServer::actingAs($bob, 'api')
            ->tool(SheetsShareTool::class, ['action' => 'get', 'path' => '/users/bob/s.ycsv'])
            ->assertHasErrors(['Missing OAuth scope: drive.share']);
    }

    public function test_sheets_cannot_reach_another_users_files(): void
    {
        $bob = $this->mcpUser('bob');
        $this->mcpUser('carol');
        Storage::disk('wgw_files')->put('users/carol/private.ycsv', "secret\n42\n");
        Passport::actingAs($bob, [McpScopes::SHEETS_READ, McpScopes::SHEETS_WRITE, McpScopes::DRIVE_SHARE], 'api', $this->mcpClient());

        WorkspaceServer::actingAs($bob, 'api')
            ->tool(SheetsReadTool::class, ['path' => '/users/carol/private.ycsv'])
            ->assertHasErrors()
            ->assertDontSee('secret');
        WorkspaceServer::actingAs($bob, 'api')
            ->tool(SheetsWriteTool::class, ['action' => 'create', 'path' => '/users/carol/new.ycsv', 'text' => "a\n"])
            ->assertHasErrors(['Access denied']);
        WorkspaceServer::actingAs($bob, 'api')
            ->tool(SheetsWriteTool::class, ['action' => 'update', 'path' => '/users/carol/private.ycsv', 'text' => "a\n"])
            ->assertHasErrors();
        WorkspaceServer::actingAs($bob, 'api')
            ->tool(SheetsShareTool::class, [
                'action' => 'set',
                'path' => '/users/carol/private.ycsv',
                'kind' => 'member',
                'shareWith' => ['bob' => ['access' => 'view']],
            ])
            ->assertHasErrors(['Cannot share this path']);
        WorkspaceServer::actingAs($bob, 'api')
            ->tool(SheetsSearchTool::class, ['query' => 'private'])
            ->assertOk()
            ->assertDontSee('private.ycsv');
        $this->assertSame("secret\n42\n", Storage::disk('wgw_files')->get('users/carol/private.ycsv'));
    }

    public function test_sheets_refuse_paths_that_are_not_ycsv(): void
    {
        $bob = $this->mcpUser('bob');
        Storage::disk('wgw_files')->put('users/bob/plain.csv', "a\n1\n");
        Passport::actingAs($bob, [McpScopes::SHEETS_READ, McpScopes::SHEETS_WRITE, McpScopes::DRIVE_SHARE], 'api', $this->mcpClient());

        WorkspaceServer::actingAs($bob, 'api')
            ->tool(SheetsReadTool::class, ['path' => '/users/bob/plain.csv'])
            ->assertHasErrors(['path must be a spreadsheet (.ycsv) Sheets file.']);
        WorkspaceServer::actingAs($bob, 'api')
            ->tool(SheetsWriteTool::class, ['action' => 'create', 'path' => '/users/bob/notes.md', 'text' => 'x'])
            ->assertHasErrors(['path must be a spreadsheet (.ycsv) Sheets file.']);
        WorkspaceServer::actingAs($bob, 'api')
            ->tool(SheetsShareTool::class, ['action' => 'get', 'path' => '/users/bob/plain.csv'])
            ->assertHasErrors(['path must be a spreadsheet (.ycsv) Sheets file.']);
    }

    public function test_sheets_write_caps_the_text_size(): void
    {
        $bob = $this->mcpUser('bob');
        Passport::actingAs($bob, [McpScopes::SHEETS_WRITE], 'api', $this->mcpClient());

        WorkspaceServer::actingAs($bob, 'api')
            ->tool(SheetsWriteTool::class, ['action' => 'create', 'path' => '/users/bob/big.ycsv', 'text' => str_repeat('a,', 40000)])
            ->assertHasErrors(['text is too large for MCP.']);
        $this->assertFalse(Storage::disk('wgw_files')->exists('users/bob/big.ycsv'));
    }

    public function test_catalog_hides_sheets_when_files_disabled(): void
    {
        $this->assertContains(SheetsWriteTool::class, app(McpToolCatalog::class)->enabledTools());
        $this->setAppSetting(WgwSettings::FILES_ENABLED, false);
        $tools = app(McpToolCatalog::class)->enabledTools();
        foreach ([SheetsSearchTool::class, SheetsReadTool::class, SheetsWriteTool::class, SheetsShareTool::class] as $tool) {
            $this->assertNotContains($tool, $tools);
        }
    }
}
