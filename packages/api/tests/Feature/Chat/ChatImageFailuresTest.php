<?php

declare(strict_types=1);

namespace Tests\Feature\Chat;

use App\Models\CalendarInstance;
use App\Services\Chat\ChatAttachmentFolders;
use App\Services\Jmap\Blobs\FreeSpaceSource;
use Illuminate\Contracts\Filesystem\Filesystem;
use Illuminate\Filesystem\FilesystemAdapter;
use Illuminate\Log\Events\MessageLogged;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;
use League\Flysystem\Config;
use League\Flysystem\Filesystem as Flysystem;
use League\Flysystem\Local\LocalFilesystemAdapter;
use League\Flysystem\UnableToDeleteDirectory;
use League\Flysystem\UnableToDeleteFile;
use League\Flysystem\UnableToMoveFile;
use Tests\Support\DriveTestFixtures;
use Tests\Support\InteractsWithChatImages;
use Tests\Support\InteractsWithFileNodeJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Chat images (#2495) when storage says no: upload refusals map to clear
 * errors, and best-effort cleanup logs instead of failing the chat write.
 */
final class ChatImageFailuresTest extends WgwDatabaseTestCase
{
    use DriveTestFixtures;
    use InteractsWithChatImages;
    use InteractsWithFileNodeJmap;

    /** @var list<string> the `op` of each logged sidecar failure */
    private array $failedOps = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDriveFixtures();
        $this->seedSharedTeamForEveryone();
    }

    protected function tearDown(): void
    {
        $this->tearDownDriveFixtures();
        parent::tearDown();
    }

    public function test_an_image_larger_than_one_copy_step_is_refused(): void
    {
        $channelId = $this->personalChannel('bob');
        $blobId = $this->uploadBlob('bob', self::pngBytes().str_repeat("\0", 1024 * 1024));
        config(['wgw.jmap.step_throughput_bytes' => 1]);

        $this->asUser('bob')->postJson($this->imagesPath($channelId), ['blobId' => $blobId])
            ->assertStatus(400)->assertJsonPath('code', 'invalidProperties');
    }

    public function test_a_full_disk_is_insufficient_storage(): void
    {
        $channelId = $this->personalChannel('bob');
        $this->app->instance(FreeSpaceSource::class, new class implements FreeSpaceSource
        {
            public function freeBytes(Filesystem $disk): int
            {
                return 3;
            }
        });

        $this->uploadImage('bob', $channelId, self::pngBytes(), 'a.png')
            ->assertStatus(507)->assertJsonPath('code', 'insufficient_storage');
    }

    public function test_a_failed_rename_is_a_server_error(): void
    {
        $channelId = $this->personalChannel('bob');
        $this->failingDisk(throw: false, fails: static fn (string $op, string $path): bool => $op === 'move' && str_contains($path, '/upload-'));

        $this->uploadImage('bob', $channelId, self::pngBytes(), 'a.png')
            ->assertStatus(500)->assertJsonPath('code', 'server_error');
    }

    public function test_cleanup_failures_are_logged_and_never_fail_the_delete(): void
    {
        $channelId = $this->personalChannel('bob');
        $nodeId = (string) $this->uploadImage('bob', $channelId, self::pngBytes(), 'a.png')->json('nodeId');
        $messageId = $this->postWithImages('bob', $channelId, [$nodeId]);
        $this->failingDisk(throw: true, fails: static fn (string $op): bool => in_array($op, ['delete', 'deleteDirectory'], true));
        $this->recordSidecarFailures();

        $this->asUser('bob')->deleteJson('/api/v1/chat/messages/'.$messageId)->assertNoContent();
        $this->asUser('bob')->deleteJson('/api/v1/chat/channels/'.$channelId)->assertNoContent();

        $this->assertContains('delete_file', $this->failedOps);
        $this->assertContains('destroy', $this->failedOps);
    }

    public function test_a_failed_folder_move_is_logged_and_the_channel_still_moves(): void
    {
        $this->appointTeamAdmin('team', 'bob');
        $channelId = $this->personalChannel('bob');
        $this->uploadImage('bob', $channelId, self::pngBytes(), 'a.png')->assertCreated();
        $this->failingDisk(throw: false, fails: static fn (string $op, string $path): bool => $op === 'move' && str_contains($path, '/.attachments/'));
        $this->recordSidecarFailures();

        $this->asUser('bob')->patchJson('/api/v1/chat/channels/'.$channelId, ['groupSlug' => 'team'])->assertOk();

        $this->assertSame(['relocate'], $this->failedOps);
        $this->assertTrue($this->files()->directoryExists('users/bob/.attachments/'.$channelId));
    }

    public function test_a_channel_without_a_drive_owner_has_no_folder(): void
    {
        $folders = $this->app->make(ChatAttachmentFolders::class);
        $orphan = new CalendarInstance(['calendarid' => 0, 'principaluri' => 'principals/a/b', 'uri' => 'chat-x']);

        $this->assertNull($folders->folderKey($orphan));
        // Nothing to delete or move, and nothing thrown.
        $folders->destroyForChannelBestEffort($orphan);
        $folders->relocateBestEffort('chat-x', 'principals/bob', 'principals/bob');

        $this->expectException(\RuntimeException::class);
        $folders->ensureFolder($orphan);
    }

    // ---- helpers ------------------------------------------------------------

    /**
     * Swaps the files disk for one whose `move`, `delete` or `deleteDirectory`
     * fails where `$fails(op, source path)` says so. `throw` follows the disk
     * option: false turns a failed move into `false`, true rethrows.
     *
     * @param  \Closure(string, string): bool  $fails
     */
    private function failingDisk(bool $throw, \Closure $fails): void
    {
        $root = (string) config('filesystems.disks.wgw_files.root');
        $adapter = new class($root, $fails) extends LocalFilesystemAdapter
        {
            /** @param \Closure(string, string): bool $fails */
            public function __construct(string $root, private readonly \Closure $fails)
            {
                parent::__construct($root);
            }

            public function move(string $source, string $destination, Config $config): void
            {
                if (($this->fails)('move', $source)) {
                    throw UnableToMoveFile::fromLocationTo($source, $destination);
                }
                parent::move($source, $destination, $config);
            }

            public function delete(string $path): void
            {
                if (($this->fails)('delete', $path)) {
                    throw UnableToDeleteFile::atLocation($path, 'refused by test');
                }
                parent::delete($path);
            }

            public function deleteDirectory(string $path): void
            {
                if (($this->fails)('deleteDirectory', $path)) {
                    throw UnableToDeleteDirectory::atLocation($path, 'refused by test');
                }
                parent::deleteDirectory($path);
            }
        };
        Storage::set('wgw_files', new FilesystemAdapter(new Flysystem($adapter), $adapter, ['throw' => $throw]));
    }

    private function recordSidecarFailures(): void
    {
        Log::listen(function (MessageLogged $event): void {
            if ($event->message === 'chat_attachments_sidecar_failed') {
                $this->failedOps[] = (string) ($event->context['op'] ?? '');
            }
        });
    }
}
