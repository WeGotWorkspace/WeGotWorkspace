<?php

declare(strict_types=1);

namespace Tests\Feature\Collab;

use App\Models\DocYjsState;
use App\Services\Collab\CollabExternalWrite;
use Illuminate\Testing\TestResponse;
use Tests\Feature\Versions\VersionHistoryTestCase;
use Tests\Support\SendsCollabLog;

/**
 * #2446 chunk A: the outside-write flag (#1349) with the update log. The link
 * row names the sidecar, epoch and log seq the text was saved with; a write
 * without text never moves the text side of the link.
 */
final class CollabLogExternalWriteTest extends VersionHistoryTestCase
{
    use SendsCollabLog;

    private const KEY = 'users/alice/plan.md';

    private const BASE = "\x01base";

    protected function setUp(): void
    {
        parent::setUp();
        config(['wgw.collab.epochs' => true]);
    }

    public function test_an_append_with_current_text_is_not_an_outside_write(): void
    {
        $this->collabSave(self::KEY, "# Plan\n", self::BASE);

        $this->append("\x02a", "# Plan, edited\n", hash('sha256', "# Plan\n"))
            ->assertJsonPath('textWritten', true)
            ->assertJsonPath('contentTag', hash('sha256', "# Plan, edited\n"));

        $this->assertSame("# Plan, edited\n", $this->files()->get(self::KEY));
        $this->load()->assertHeaderMissing(CollabExternalWrite::HEADER);
    }

    public function test_unacknowledged_appends_and_folds_over_an_outside_write_are_refused(): void
    {
        $this->collabSave(self::KEY, "# Plan\n", self::BASE);
        $this->append("\x02a")->assertCreated();
        $this->dav('PUT', self::KEY, "# Outside\n")->assertSuccessful();

        $this->append("\x02b")
            ->assertStatus(409)
            ->assertHeader('Content-Type', 'application/problem+json')
            ->assertJsonPath('code', 'external_write');
        $this->fold("\x01folded", 1, '"'.sha1(self::BASE).'"')
            ->assertStatus(409)
            ->assertJsonPath('code', 'external_write');

        $this->assertSame("# Outside\n", $this->files()->get(self::KEY));
        $this->assertSame(self::BASE, $this->sidecar());
        $frame = self::readLogFrame((string) $this->load()->getContent());
        $this->assertSame(["\x02a"], $frame['entries']);
    }

    public function test_a_conditional_load_does_not_304_while_the_flag_is_set(): void
    {
        $this->collabSave(self::KEY, "# Plan\n", self::BASE);
        $this->append("\x02a")->assertCreated();
        $tag = (string) $this->load()->headers->get('ETag');
        $this->load(['If-None-Match' => $tag])->assertStatus(304);

        $this->dav('PUT', self::KEY, "# Outside\n")->assertSuccessful();

        $this->load(['If-None-Match' => $tag])
            ->assertOk()
            ->assertHeader(CollabExternalWrite::HEADER, '1')
            ->assertHeader('ETag', $tag);
    }

    public function test_a_sidecar_without_a_row_then_a_yjs_only_append_still_flags_an_outside_write(): void
    {
        $this->files()->put(self::KEY, "# Old\n");
        $this->files()->put('users/alice/.plan.md.yjs', self::BASE);

        $this->append("\x02a")->assertCreated();
        $this->dav('PUT', self::KEY, "# Outside\n")->assertSuccessful();

        $this->load()->assertHeader(CollabExternalWrite::HEADER, '1');
    }

    public function test_a_row_saved_before_the_log_columns_still_flags_an_outside_write(): void
    {
        config(['wgw.collab.epochs' => false]);
        $this->collabSave(self::KEY, "# Plan\n", self::BASE);
        DocYjsState::query()->where('storage_key', self::KEY)->update(['epoch' => null, 'log_seq' => null]);

        // A null epoch and seq read as e0 and 0: an untouched document is not flagged.
        $this->load()->assertHeaderMissing(CollabExternalWrite::HEADER);
        $this->withBearer($this->token)
            ->get('/api/v1/files/collaboration?path='.rawurlencode('/'.self::KEY).'&format=yjs')
            ->assertOk()
            ->assertHeaderMissing(CollabExternalWrite::HEADER);

        $this->dav('PUT', self::KEY, "# Outside\n")->assertSuccessful();

        $this->load()->assertHeader(CollabExternalWrite::HEADER, '1');
    }

    public function test_the_flag_survives_later_acknowledged_yjs_only_writes(): void
    {
        $this->collabSave(self::KEY, "# Plan\n", self::BASE);
        $this->dav('PUT', self::KEY, "# Outside\n")->assertSuccessful();
        $seen = $this->seenTextEtag();

        // The client took the identity restore; its updates carry no text yet.
        $this->append("\x02restore", headers: [CollabExternalWrite::HEADER => $seen])->assertCreated();
        $this->append("\x02more", headers: [CollabExternalWrite::HEADER => $seen])->assertCreated();
        $tag = (string) $this->load()->assertHeader(CollabExternalWrite::HEADER, '1')->headers->get('ETag');

        $this->load(['If-None-Match' => $tag])->assertOk()->assertHeader(CollabExternalWrite::HEADER, '1');
        $this->fold("\x01merged", 2, '"'.sha1(self::BASE).'"', [CollabExternalWrite::HEADER => $seen])->assertOk();
        $this->load()->assertHeader(CollabExternalWrite::HEADER, '1');

        // The first write with the text clears it.
        $this->append("\x02c", "# Outside, kept\n", hash('sha256', "# Outside\n"), [CollabExternalWrite::HEADER => $seen])
            ->assertJsonPath('textWritten', true);
        $this->load()->assertHeaderMissing(CollabExternalWrite::HEADER);
    }

    /**
     * @param  array<string, string>  $headers
     */
    private function append(string $update, ?string $text = null, ?string $textMatch = null, array $headers = []): TestResponse
    {
        $header = ['epoch' => 'e0'];
        if ($textMatch !== null) {
            $header['textMatch'] = $textMatch;
        }

        return $this->withBearer($this->token)->sendLog(
            'POST',
            '/api/v1/files/collaboration/updates?path='.rawurlencode('/'.self::KEY),
            self::logFrame($header, $update, $text),
            $headers,
        );
    }

    /**
     * @param  array<string, string>  $headers
     */
    private function fold(string $base, int $foldsThrough, string $ifMatch, array $headers = []): TestResponse
    {
        return $this->withBearer($this->token)->sendLog(
            'PUT',
            '/api/v1/files/collaboration?path='.rawurlencode('/'.self::KEY),
            self::logFrame(['epoch' => 'e0', 'foldsThrough' => $foldsThrough], $base),
            ['If-Match' => $ifMatch, ...$headers],
        );
    }

    /**
     * @param  array<string, string>  $headers
     */
    private function load(array $headers = []): TestResponse
    {
        return $this->withBearer($this->token)
            ->withHeaders($headers)
            ->get('/api/v1/files/collaboration?path='.rawurlencode('/'.self::KEY).'&format=yjs-log');
    }

    private function seenTextEtag(): string
    {
        return (string) $this->withBearer($this->token)
            ->get('/api/v1/files/collaboration?path='.rawurlencode('/'.self::KEY))
            ->headers->get('ETag');
    }

    private function sidecar(): string
    {
        return (string) $this->files()->get('users/alice/.plan.md.yjs');
    }
}
