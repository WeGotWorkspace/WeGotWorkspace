<?php

declare(strict_types=1);

namespace Tests\Unit\Notify;

use App\Services\Notify\DocsSharedNotify;
use PHPUnit\Framework\TestCase;

final class DocsSharedNotifyTest extends TestCase
{
    public function test_markdown_share_stores_references_only(): void
    {
        $data = DocsSharedNotify::eventData('Bob', '/users/bob/notes.md', 'fn-1', 'share-1');

        $this->assertSame([
            'actorUsername' => 'bob',
            'shareId' => 'share-1',
            'nodeId' => 'fn-1',
            'navigate' => '/docs',
            'tag' => 'docs.shared:share-1',
        ], $data);
    }

    public function test_non_markdown_share_navigates_to_drive(): void
    {
        $data = DocsSharedNotify::eventData('alice', '/users/alice/deck.pdf', 'fn-2', 'share-2');

        $this->assertSame('/drive', $data['navigate']);
        $this->assertArrayNotHasKey('path', $data);
    }

    public function test_resolved_facts_format_as_before(): void
    {
        $copy = DocsSharedNotify::formatCopy(['actor' => 'bob', 'path' => '/users/bob/notes.md', 'fileName' => 'notes.md']);
        $this->assertSame('bob shared notes.md with you', $copy['title']);
        $this->assertSame('/users/bob/notes.md', $copy['body']);
    }

    public function test_basename_only_path_omits_subtitle(): void
    {
        $this->assertNull(DocsSharedNotify::pathSubtitle('notes.md', 'notes.md'));
        $this->assertSame('/users/bob/notes.md', DocsSharedNotify::pathSubtitle('/users/bob/notes.md', 'notes.md'));
    }
}
