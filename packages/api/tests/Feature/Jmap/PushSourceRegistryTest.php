<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Services\Jmap\Push\PushSourceRegistry;
use App\Services\Jmap\Push\PushStateSource;
use App\Services\Jmap\Push\PushTypesDocs;
use Tests\TestCase;

/**
 * The push source registry (Epic #2525): the list is well formed, and the OpenAPI type list and
 * the types table in the docs are the ones generated from it.
 * Regenerate with `php artisan wgw:jmap-push:docs`.
 */
final class PushSourceRegistryTest extends TestCase
{
    public function test_the_registry_lists_each_type_once_in_id_order(): void
    {
        $registry = app(PushSourceRegistry::class);

        $this->assertSame([
            'Note', 'Notebook', 'CalendarEvent', 'Calendar', 'ContactCard', 'AddressBook',
            'ChatMessage', 'ChatChannel', 'FileNode', 'Task', 'TaskList', 'Notification',
            'DocThread', 'ThreadEntry', 'RtcRoom', 'Project', 'ProjectCollaborator', 'MeetCall',
            'TeamAvailability', 'Email', 'AppPassword', 'Device', 'McpGrant', 'FileVersion', 'FileShare', 'UserSettings',
            'CalendarSchedulingNotification', 'CalendarSubscription', 'WorkingHours', 'AvailabilitySettings',
            'CalendarReplyMailbox', 'Team', 'AdminUser', 'AdminTeam',
            'FederationProvider', 'FederationPartner', 'FederationIdentity', 'FederationInvitation', 'FederationClient',
            'AdminSettings', 'AdminSecurityPolicy', 'AdminJob', 'AdminBackup',
        ], $registry->types());
        foreach ($registry->sources() as $source) {
            $this->assertInstanceOf(PushStateSource::class, $source);
            $this->assertNotSame([], $source->types(), $source->name());
            $this->assertNotSame('', $source->stateSource(), $source->name());
            $this->assertNotSame('', $source->note(), $source->name());
        }
    }

    public function test_openapi_and_the_docs_types_table_are_generated_from_the_registry(): void
    {
        $docs = app(PushTypesDocs::class);

        $openApi = (string) file_get_contents(base_path('openapi/openapi.json'));
        $this->assertSame($openApi, $docs->applyToOpenApi($openApi), 'Run: php artisan wgw:jmap-push:docs');

        $markdownPath = base_path('../../docs/architecture/jmap-push.md');
        if (! is_file($markdownPath)) {
            $this->markTestSkipped('The API package is tested without the repository docs.');
        }
        $markdown = (string) file_get_contents($markdownPath);
        $this->assertSame($markdown, $docs->applyToMarkdown($markdown), 'Run: php artisan wgw:jmap-push:docs');
    }
}
