<?php

declare(strict_types=1);

namespace Tests\Feature\Teams\Removal;

use App\Mcp\Servers\WorkspaceServer;
use App\Mcp\Tools\CalendarEventsTool;
use App\Mcp\Tools\ContactQueryTool;
use App\Mcp\Tools\DocsReadTool;
use App\Mcp\Tools\DriveReadTool;
use App\Mcp\Tools\DriveWriteTool;
use App\Mcp\Tools\MeetMessageListTool;
use App\Mcp\Tools\NotesQueryTool;
use App\Mcp\Tools\NoteWriteTool;
use App\Mcp\Tools\TasksListTool;
use App\Models\User;
use App\Services\Mcp\McpScopes;
use Laravel\Passport\Passport;
use PHPUnit\Framework\AssertionFailedError;
use Tests\Support\ConfiguresMcp;
use Tests\Support\WgwDatabaseTestCase;

/**
 * #2887: an MCP client's token belongs to a person and reaches what that person reaches now.
 * With every read and write scope granted, C's tools see the Team's and the Project's content
 * as a member, and nothing of it once C was removed; the same token is not refused for everyone.
 */
final class MemberRemovalMcpTest extends WgwDatabaseTestCase
{
    use ConfiguresMcp;
    use ReadsTeamContent;
    use TeamRemovalWorld;

    protected function setUp(): void
    {
        parent::setUp();
        $this->enableMcp();
        $this->seedContentBeforeC();
    }

    public function test_c_tools_reach_the_team_as_a_member_and_nothing_after_removal(): void
    {
        $this->addToTeam('fred');
        $member = $this->reads('fred');
        $this->assertSame([], array_keys(array_filter($member, static fn (bool $seen): bool => ! $seen)), 'member, unreachable: '.json_encode($member));

        $this->removeFromTeam('fred');

        $removed = $this->reads('fred');
        $this->assertSame([], array_keys(array_filter($removed, static fn (bool $seen): bool => $seen)), 'removed, still reachable');
        $this->assertSame([], array_keys(array_filter($this->writes('fred'), static fn (bool $done): bool => $done)), 'removed, writes');
        $this->assertSame([], array_keys(array_filter($this->reads('dave'), static fn (bool $seen): bool => ! $seen)), 'B still reaches it all');
    }

    /** @return array<string, bool> */
    private function reads(string $user): array
    {
        return [
            'notes' => $this->sees($user, McpScopes::NOTES_READ, NotesQueryTool::class, ['notebookId' => $this->resource('notebookId')], 'Walk note'),
            'tasks' => $this->sees($user, McpScopes::TASKS_READ, TasksListTool::class, ['taskListId' => $this->resource('taskListId')], 'Walk task'),
            'calendar' => $this->sees($user, McpScopes::CALENDAR_READ, CalendarEventsTool::class, ['calendarId' => $this->resource('calendarId')], 'Walk event'),
            'contacts' => $this->sees($user, McpScopes::CONTACTS_READ, ContactQueryTool::class, ['addressBookId' => 'group-t1'], 'Walk Contact'),
            'drive' => $this->sees($user, McpScopes::DRIVE_READ, DriveReadTool::class, ['path' => '/groups/t1/Launch/plan.md'], 'Walk plan'),
            'docs' => $this->sees($user, McpScopes::DOCS_READ, DocsReadTool::class, ['path' => '/groups/t1/Launch/plan.md'], 'Walk plan'),
            'meet' => $this->sees($user, McpScopes::MEET_READ, MeetMessageListTool::class, ['channelId' => $this->resource('channelId')], 'walk message'),
        ];
    }

    /** @return array<string, bool> */
    private function writes(string $user): array
    {
        $done = fn (string $scope, string $tool, array $args): bool => $this->sees($user, $scope, $tool, $args, 'ok-marker', true);

        return [
            'drive' => $done(McpScopes::DRIVE_WRITE, DriveWriteTool::class, ['action' => 'write_text', 'path' => '/groups/t1/Launch/mcp-'.$user.'.txt', 'text' => 'x']),
            'notes' => $done(McpScopes::NOTES_WRITE, NoteWriteTool::class, ['action' => 'create', 'notebookId' => $this->resource('notebookId'), 'title' => 'mcp '.$user, 'body' => 'x']),
        ];
    }

    /** @param array<string, mixed> $arguments */
    private function sees(string $user, string $scope, string $tool, array $arguments, string $needle, bool $okIsEnough = false): bool
    {
        $account = User::query()->where('username', $user)->firstOrFail();
        Passport::actingAs($account, [$scope], 'api', $this->mcpClient());

        try {
            $response = WorkspaceServer::actingAs($account, 'api')->tool($tool, $arguments);
            $okIsEnough ? $response->assertOk() : $response->assertOk()->assertSee($needle);
        } catch (AssertionFailedError) {
            return false;
        }

        return true;
    }
}
