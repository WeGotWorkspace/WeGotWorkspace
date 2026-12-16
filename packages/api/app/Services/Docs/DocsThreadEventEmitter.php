<?php

declare(strict_types=1);

namespace App\Services\Docs;

use App\Events\EventDispatch;
use App\Services\Drive\CollabDocFormats;
use App\Services\Drive\DriveShareAuthorizer;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Services\Notify\DocsThreadActivityNotify;
use App\Services\Notify\NotificationProjects;
use App\Services\Notify\ThreadMentionedNotify;
use App\Services\Threads\ThreadNotifier;

/**
 * Fires docs.thread_activity and docs|sheets.mentioned into the suite notify pipeline from the thread save-path.
 */
final class DocsThreadEventEmitter
{
    /** Most people one comment can notify by name, so a long @-list is not spam. */
    public const MAX_MENTION_RECIPIENTS = ThreadNotifier::MAX_RECIPIENTS;

    public function __construct(
        private readonly EventDispatch $events,
        private readonly FileNodeIndexService $fileNodes,
        private readonly DriveShareAuthorizer $authorizer,
        private readonly CollabDocFormats $formats,
    ) {}

    /**
     * @param  list<string>  $participantUsernames  prior + current authors (actor still filtered by NotifyListener)
     * @param  list<string>  $mentionUsernames  @principals of earlier comments in the thread, who follow it
     * @param  list<string>  $newMentions  @principals named in this very comment: they get `docs|sheets.mentioned`
     */
    public function posted(
        string $kind,
        string $path,
        string $threadId,
        string $messageId,
        string $actor,
        bool $isReply = false,
        array $participantUsernames = [],
        array $mentionUsernames = [],
        ?string $snippet = null,
        array $newMentions = [],
    ): void {
        // Only people who may read the file are told anything about it: a title or
        // snippet for an unreadable file would leak (#2591).
        $readableMentions = $this->readableMentions($path, $actor, $newMentions);
        $mentioned = array_slice($readableMentions, 0, self::MAX_MENTION_RECIPIENTS);
        // Readers past the cap still follow the thread: they get the general row.
        $overflow = array_slice($readableMentions, self::MAX_MENTION_RECIPIENTS);
        $this->mentioned($kind, $path, $threadId, $actor, $mentioned, $snippet);
        $followers = $this->readable($path, $mentionUsernames);
        // Earlier commenters too: one whose access was taken away hears nothing more (#2840).
        $participants = $this->readable($path, $participantUsernames);

        $owners = DocsThreadActivityNotify::pathAclOwnerUsernames($path);
        // A mentioned person gets the mention row instead of the general one.
        $recipients = array_values(array_diff(
            DocsThreadActivityNotify::unionRecipients($owners, $participants, [...$followers, ...$overflow]),
            $mentioned,
        ));
        if ($recipients === []) {
            return;
        }

        $this->events->fireMutation(
            $actor,
            'docs',
            DocsThreadActivityNotify::ACTION,
            $path,
            [
                ...DocsThreadActivityNotify::eventData(
                    DocsThreadActivityNotify::actorLabel($actor),
                    $path,
                    $threadId,
                    $messageId,
                    $kind,
                    $isReply,
                    $recipients,
                    $snippet,
                    $this->fileNodes->liveByKey(ltrim($path, '/'))?->node_id,
                ),
                ...app(NotificationProjects::class)->scopeForPath($path),
            ],
        );
    }

    /**
     * @param  list<string>  $mentioned  readable, not the actor, capped
     */
    private function mentioned(string $kind, string $path, string $threadId, string $actor, array $mentioned, ?string $snippet): void
    {
        if ($mentioned === []) {
            return;
        }
        $domain = $this->formats->docTypeForPath($path) === 'spreadsheet' ? 'sheets' : 'docs';
        $nodeId = $this->fileNodes->liveByKey(ltrim($path, '/'))?->node_id;
        $dedupe = ThreadMentionedNotify::dedupeKey($domain, $threadId);
        $preview = $snippet !== null ? mb_substr(trim($snippet), 0, ThreadNotifier::SNIPPET_MAX) : '';
        $navigate = DocsThreadActivityNotify::navigate($path, $nodeId);

        $this->events->fireMutation($actor, $domain, ThreadMentionedNotify::ACTION, $path, [
            'recipients' => $mentioned,
            'actor' => DocsThreadActivityNotify::actorLabel($actor),
            'summary' => basename($path) ?: $path,
            'subjectId' => $threadId,
            'kind' => $kind,
            'path' => $path,
            'snippet' => $preview === '' ? null : $preview,
            'navigate' => $domain === 'sheets' ? preg_replace('#^/docs#', '/sheets', $navigate) : $navigate,
            'tag' => $dedupe,
            'dedupe_key' => $dedupe,
            'supersede' => true,
            ...app(NotificationProjects::class)->scopeForPath($path),
        ]);
    }

    /**
     * @param  list<string>  $usernames
     * @return list<string> lowercased, not the actor, who may view $path
     */
    private function readableMentions(string $path, string $actor, array $usernames): array
    {
        return array_values(array_filter(
            $this->readable($path, $usernames),
            static fn (string $name): bool => strcasecmp($name, $actor) !== 0,
        ));
    }

    /**
     * @param  list<string>  $usernames
     * @return list<string> the ones who may view $path
     */
    private function readable(string $path, array $usernames): array
    {
        $out = [];
        foreach ($usernames as $username) {
            $name = strtolower(trim($username));
            if ($name === '' || isset($out[$name])) {
                continue;
            }
            if ($this->authorizer->mayView($path, ['username' => $name, 'role' => 'user'])) {
                $out[$name] = $name;
            }
        }

        return array_values($out);
    }
}
