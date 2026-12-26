<?php

declare(strict_types=1);

namespace Tests\Unit\Notify;

use App\Services\Notify\DocsThreadActivityNotify;
use PHPUnit\Framework\TestCase;

final class DocsThreadActivityNotifyTest extends TestCase
{
    public function test_event_data_holds_references_and_copy_formats_from_resolved_facts(): void
    {
        $id = 'fn-'.str_repeat('a', 32);
        $data = DocsThreadActivityNotify::eventData('Alice', $id, 'thread-1', 'msg-1', 'comment', false, ['bob']);

        $this->assertSame('alice', $data['actorUsername']);
        $this->assertSame($id, $data['nodeId']);
        $this->assertSame('msg-1', $data['messageId']);
        $this->assertSame('comment', $data['kind']);
        $this->assertFalse($data['isReply']);
        $this->assertSame('/docs?id='.$id, $data['navigate']);
        $this->assertSame('docs.thread_activity:thread-1', $data['dedupe_key']);
        foreach (['actor', 'path', 'fileName', 'snippet'] as $text) {
            $this->assertArrayNotHasKey($text, $data);
        }

        $facts = [...$data, 'actor' => 'Alice', 'fileName' => 'plan.md', 'snippet' => 'please clarify'];
        $copy = DocsThreadActivityNotify::formatCopy($facts);
        $this->assertSame('Alice left a comment on plan.md', $copy['title']);
        $this->assertSame('please clarify', $copy['body']);

        $reply = DocsThreadActivityNotify::formatCopy([
            ...$facts,
            'isReply' => true,
            'snippet' => 'working on it',
        ]);
        $this->assertSame('Alice replied on plan.md', $reply['title']);
        $this->assertSame('working on it', $reply['body']);
    }

    public function test_navigate_links_by_node_id_never_by_path(): void
    {
        $id = 'fn-'.str_repeat('a', 32);
        $this->assertSame('/docs?id='.$id, DocsThreadActivityNotify::navigate($id));
        $this->assertSame('/docs', DocsThreadActivityNotify::navigate('not-a-node'));
    }

    public function test_suggestion_copy_and_path_owners(): void
    {
        $copy = DocsThreadActivityNotify::formatCopy([
            'actor' => 'Bob',
            'fileName' => 'notes.md',
            'kind' => 'suggestion',
            'isReply' => false,
        ]);
        $this->assertSame('Bob left a suggestion on notes.md', $copy['title']);

        $this->assertSame(['bob'], DocsThreadActivityNotify::pathAclOwnerUsernames('/users/bob/docs/a.md'));
        $this->assertSame([], DocsThreadActivityNotify::pathAclOwnerUsernames('/shared/x.md'));
    }

    public function test_union_recipients_dedupes(): void
    {
        $this->assertSame(
            ['bob', 'alice', 'carol'],
            DocsThreadActivityNotify::unionRecipients(['bob', 'alice'], ['alice'], ['carol', 'bob']),
        );
    }
}
