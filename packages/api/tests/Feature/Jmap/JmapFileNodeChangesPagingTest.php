<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Models\JmapFileNode;
use App\Services\Jmap\FileNodes\FileNodeChangeCursor;
use App\Services\Jmap\FileNodes\FileNodeChangeFeed;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Services\Jmap\FileNodes\FileNodeVisibility;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Versions\WriteKind;
use App\Storage\WgwStorage;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\File;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\DriveTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * `maxChanges` on FileNode/changes: a page never holds more, the state it returns continues
 * where it stopped, and walking the pages ends in the same tree as one answer does, also
 * when files change between two pages.
 */
final class JmapFileNodeChangesPagingTest extends WgwDatabaseTestCase
{
    use DriveTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDriveFixtures();
        config(['wgw.jmap.maintenance_share' => 0]);
    }

    protected function tearDown(): void
    {
        $this->tearDownDriveFixtures();
        parent::tearDown();
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array{0: string, 1: array<string, mixed>}
     */
    private function jmap(string $user, string $method, array $args): array
    {
        return $this->withBearer($this->issueBearerTokenFor($user))->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::FILENODE],
            'methodCalls' => [[$method, ['accountId' => $user, ...$args], 'c']],
        ])->assertOk()->json('methodResponses.0');
    }

    private function state(string $user = 'bob'): string
    {
        return (string) $this->jmap($user, 'FileNode/get', ['ids' => []])[1]['state'];
    }

    /** @return array<string, mixed> */
    private function changes(string $since, ?int $max, string $user = 'bob'): array
    {
        [$name, $result] = $this->jmap($user, 'FileNode/changes', ['sinceState' => $since, 'maxChanges' => $max]);
        $this->assertSame('FileNode/changes', $name, json_encode($result, JSON_THROW_ON_ERROR));
        if ($max !== null) {
            $this->assertLessThanOrEqual($max, count($result['created']) + count($result['updated']) + count($result['destroyed']));
        }

        return $result;
    }

    private function index(): FileNodeIndexService
    {
        return app(FileNodeIndexService::class);
    }

    private function addFile(string $key): string
    {
        app(WgwStorage::class)->files()->put($key, $key);

        return (string) $this->index()->recordCreate($key, hash('sha256', $key), null, WriteKind::Create)?->node_id;
    }

    private function move(string $from, string $to): void
    {
        app(WgwStorage::class)->files()->move($from, $to);
        $this->index()->recordMove($from, $to);
    }

    public function test_pages_follow_each_other_until_nothing_is_left(): void
    {
        $since = $this->state();
        $ids = array_map(fn (int $i): string => $this->addFile("users/bob/f{$i}.txt"), range(1, 7));

        $seen = [];
        $sizes = [];
        $state = $since;
        do {
            $page = $this->changes($state, 3);
            $seen = [...$seen, ...$page['created']];
            $sizes[] = count($page['created']);
            $this->assertSame($state, $page['oldState']);
            $state = $page['newState'];
        } while ($page['hasMoreChanges']);

        $this->assertSame($ids, $seen);
        $this->assertSame([3, 3, 1], $sizes);
        $this->assertSame($this->state(), $state);
    }

    public function test_without_max_changes_everything_comes_at_once(): void
    {
        $since = $this->state();
        $ids = array_map(fn (int $i): string => $this->addFile("users/bob/f{$i}.txt"), range(1, 7));

        $all = $this->changes($since, null);

        $this->assertSame($ids, $all['created']);
        $this->assertFalse($all['hasMoreChanges']);
        $this->assertSame($this->state(), $all['newState']);
    }

    public function test_an_exact_fit_is_the_last_page(): void
    {
        $since = $this->state();
        $this->addFile('users/bob/a.txt');
        $this->addFile('users/bob/b.txt');

        $page = $this->changes($since, 2);

        $this->assertCount(2, $page['created']);
        $this->assertFalse($page['hasMoreChanges']);
    }

    public function test_one_folder_copy_larger_than_a_page_is_split(): void
    {
        foreach (range(1, 5) as $i) {
            $this->addFile("users/bob/Trip/f{$i}.txt");
        }
        $since = $this->state();
        app(WgwStorage::class)->files()->makeDirectory('users/bob/Copy');
        $this->index()->recordCopy('users/bob/Trip', 'users/bob/Copy');
        $this->assertSame(1, JmapFileNode::query()->where('storage_key', 'like', 'users/bob/Copy%')->distinct()->count('created_seq'));

        $seen = [];
        do {
            $page = $this->changes($since, 2);
            $this->assertSame([], $page['updated']);
            $seen = [...$seen, ...$page['created']];
            $since = $page['newState'];
        } while ($page['hasMoreChanges']);

        $this->assertCount(6, $seen);
        $this->assertCount(6, array_unique($seen));
    }

    public function test_a_file_is_created_before_it_is_updated_also_across_pages(): void
    {
        $since = $this->state();
        $early = $this->addFile('users/bob/early.txt');
        $other = $this->addFile('users/bob/other.txt');
        $this->index()->recordContentWrite('users/bob/early.txt', hash('sha256', 'new'), null, WriteKind::Outside);

        $first = $this->changes($since, 1);
        $second = $this->changes($first['newState'], 1);
        $third = $this->changes($second['newState'], 1);

        $this->assertSame([$early], $first['created']);
        $this->assertSame([$other], $second['created']);
        $this->assertSame([$early], $third['updated']);
        $this->assertFalse($third['hasMoreChanges']);
    }

    public function test_a_folder_moved_into_sight_arrives_in_pages(): void
    {
        $ids = array_map(fn (int $i): string => $this->addFile("users/alice/Plans/f{$i}.txt"), range(1, 5));
        $since = $this->state();
        $this->move('users/alice/Plans', 'groups/team/Plans');

        $seen = [];
        do {
            $page = $this->changes($since, 2);
            $seen = [...$seen, ...$page['updated'], ...$page['created']];
            $since = $page['newState'];
        } while ($page['hasMoreChanges']);

        $this->assertEmpty(array_diff($ids, $seen));
    }

    public function test_a_folder_that_was_away_while_a_page_was_read_still_arrives(): void
    {
        $inside = $this->addFile('users/alice/Plans/inside.txt');
        $since = $this->state();
        $this->addFile('users/bob/a.txt');
        $this->move('users/alice/Plans', 'groups/team/Plans');
        $this->addFile('users/bob/b.txt');
        $this->move('groups/team/Plans', 'users/alice/Plans');

        $page = $this->changes($since, 2);
        $this->assertCount(2, $page['created']);
        $this->assertTrue($page['hasMoreChanges']);
        $this->move('users/alice/Plans', 'groups/team/Plans');
        $rest = $this->changes($page['newState'], null);

        // The first page could not show it, so the second has to.
        $this->assertContains($inside, $rest['updated']);
    }

    public function test_a_folder_that_left_sight_again_between_two_pages_is_destroyed_for_the_client(): void
    {
        $roots = ['users/bob', 'groups/team'];
        $this->addFile('groups/team/Plans/inside.txt');
        $since = $this->state();
        $known = $this->visibleIds($roots);
        $this->move('groups/team/Plans', 'users/alice/Plans');
        $this->addFile('users/bob/a.txt');
        $this->addFile('users/bob/b.txt');
        $this->move('users/alice/Plans', 'groups/team/Plans');

        $page = $this->changes($since, 2);
        $this->assertTrue($page['hasMoreChanges']);
        foreach ([...$page['created'], ...$page['updated']] as $id) {
            $known[$id] = 0;
        }
        foreach ($page['destroyed'] as $id) {
            unset($known[$id]);
        }
        $this->move('groups/team/Plans', 'users/alice/Plans');
        do {
            $page = $this->changes($page['newState'], 2);
            foreach ([...$page['created'], ...$page['updated']] as $id) {
                $known[$id] = 0;
            }
            foreach ($page['destroyed'] as $id) {
                unset($known[$id]);
            }
        } while ($page['hasMoreChanges']);

        $expected = array_keys($this->visibleIds($roots));
        $held = array_keys($known);
        sort($expected);
        sort($held);
        $this->assertSame($expected, $held);
    }

    public function test_a_folder_that_moves_in_and_out_while_the_rows_are_read_still_reaches_the_client(): void
    {
        $inside = $this->addFile('users/alice/Plans/inside.txt');
        $since = $this->state();
        $this->move('users/alice/Plans', 'groups/team/Plans');
        $armed = true;
        // Between the state the answer is read at and the rows it reads: the folder leaves again.
        DB::connection('wgw')->beforeExecuting(function (string $query) use (&$armed): void {
            if ($armed && str_contains($query, 'AS place')) {
                $armed = false;
                $this->move('groups/team/Plans', 'users/alice/Plans');
            }
        });

        $first = $this->changes($since, null);
        $this->assertFalse($armed);
        $this->move('users/alice/Plans', 'groups/team/Plans');
        $second = $this->changes($first['newState'], null);

        $this->assertContains($inside, [...$second['updated'], ...$second['created']]);
    }

    public function test_moving_a_large_folder_within_sight_is_one_change_and_one_page(): void
    {
        foreach (range(1, 30) as $i) {
            $this->addFile("users/bob/Trip/f{$i}.txt");
        }
        $folder = JmapFileNode::query()->where('storage_key', 'users/bob/Trip')->value('node_id');
        $since = $this->state();
        $this->move('users/bob/Trip', 'users/bob/Holiday');

        $page = $this->changes($since, 5);

        $this->assertSame([$folder], $page['updated']);
        $this->assertFalse($page['hasMoreChanges']);
    }

    public function test_changes_of_other_people_do_not_fill_a_page(): void
    {
        $since = $this->state();
        foreach (range(1, 20) as $i) {
            $this->addFile("users/alice/f{$i}.txt");
        }
        $mine = $this->addFile('users/bob/mine.txt');

        $page = $this->changes($since, 5);

        $this->assertSame([$mine], $page['created']);
        $this->assertFalse($page['hasMoreChanges']);
    }

    public function test_the_query_reads_only_rows_under_the_roots(): void
    {
        $since = $this->index()->currentSeq();
        foreach (range(1, 40) as $i) {
            $this->addFile("users/alice/f{$i}.txt");
        }
        $this->addFile('users/bob/mine.txt');
        $loaded = 0;
        JmapFileNode::retrieved(function () use (&$loaded): void {
            $loaded++;
        });

        app(FileNodeChangeFeed::class)->changesSince(new FileNodeChangeCursor($since), ['users/bob', 'groups/team']);

        $this->assertLessThanOrEqual(2, $loaded);
    }

    /** @return array<string, array{string}> */
    public static function badStates(): array
    {
        return [
            'another node id shape' => ['%s.fn-%%'],
            'two node ids' => ['%s.fn-a.fn-b'],
            'an empty node id' => ['%s.'],
        ];
    }

    #[DataProvider('badStates')]
    public function test_a_bent_page_state_is_refused(string $format): void
    {
        [$name, $error] = $this->jmap('bob', 'FileNode/changes', ['sinceState' => sprintf($format, $this->state()), 'maxChanges' => 5]);

        $this->assertSame('error', $name);
        $this->assertSame('cannotCalculateChanges', $error['type']);
    }

    public function test_a_page_state_of_someone_else_is_refused(): void
    {
        $since = $this->state('alice');
        $this->addFile('users/alice/a.txt');
        $this->addFile('users/alice/b.txt');
        $page = $this->changes($since, 1, 'alice');
        $this->assertTrue($page['hasMoreChanges']);

        [$name, $error] = $this->jmap('bob', 'FileNode/changes', ['sinceState' => $page['newState']]);

        $this->assertSame('error', $name);
        $this->assertSame('cannotCalculateChanges', $error['type']);
    }

    public function test_a_page_state_inside_a_pruned_sequence_is_refused(): void
    {
        $since = $this->state();
        $this->addFile('users/bob/a.txt');
        $this->addFile('users/bob/b.txt');
        $page = $this->changes($since, 1);
        DB::connection('wgw')->table('jmap_file_node_meta')->update(['pruned_seq' => $this->index()->currentSeq() - 1]);

        [$name, $error] = $this->jmap('bob', 'FileNode/changes', ['sinceState' => $page['newState']]);

        $this->assertSame('error', $name);
        $this->assertSame('cannotCalculateChanges', $error['type']);
    }

    /** @return array<string, array{int}> */
    public static function seeds(): array
    {
        return array_combine(array_map(static fn (int $seed): string => "seed {$seed}", range(1, 12)), array_map(static fn (int $seed): array => [$seed], range(1, 12)));
    }

    /**
     * A client that only applies pages, against random writes between them: creates, edits,
     * deletes, copies and moves within, into and out of its sight.
     */
    #[DataProvider('seeds')]
    public function test_a_client_that_follows_pages_ends_with_the_tree_of_the_server(int $seed): void
    {
        mt_srand($seed);
        $roots = ['users/bob', 'groups/team'];
        $feed = app(FileNodeChangeFeed::class);
        $this->state();
        $known = $this->visibleIds($roots);
        $cursor = new FileNodeChangeCursor($this->index()->currentSeq());
        $serial = 0;

        for ($step = 0; $step < 60; $step++) {
            foreach (range(1, mt_rand(1, 4)) as $ignored) {
                $this->randomWrite($serial);
            }
            $this->applyPage($feed, $roots, $cursor, $known, mt_rand(1, 4));
        }
        do {
            $more = $this->applyPage($feed, $roots, $cursor, $known, mt_rand(1, 4));
        } while ($more);

        $expected = $this->visibleIds($roots);
        ksort($known);
        ksort($expected);
        $this->assertSame($expected, $known);
    }

    /**
     * @param  list<string>  $roots
     * @param  array<string, int>  $known  node id => the change the client has of it
     */
    private function applyPage(FileNodeChangeFeed $feed, array $roots, FileNodeChangeCursor &$cursor, array &$known, int $max): bool
    {
        $current = $this->index()->currentSeq();
        $page = $feed->changesSince($cursor, $roots, $max);
        $this->assertNotNull($page);
        $this->assertLessThanOrEqual($max, count($page['created']) + count($page['updated']) + count($page['destroyed']));
        foreach ([...$page['created'], ...$page['updated']] as $id) {
            // The client follows with FileNode/get and stores what is there now.
            $known[$id] = (int) JmapFileNode::query()->where('node_id', $id)->value('change_seq');
        }
        foreach ($page['destroyed'] as $id) {
            unset($known[$id]);
        }
        $cursor = $page['end'] ?? new FileNodeChangeCursor($current);

        return $page['end'] !== null;
    }

    /**
     * @param  list<string>  $roots
     * @return array<string, int>
     */
    private function visibleIds(array $roots): array
    {
        $ids = [];
        foreach (JmapFileNode::query()->whereNull('deleted_at')->get() as $node) {
            if (FileNodeVisibility::isVisibleKey((string) $node->storage_key, $roots)) {
                $ids[(string) $node->node_id] = (int) $node->change_seq;
            }
        }

        return $ids;
    }

    private function randomWrite(int &$serial): void
    {
        $serial++;
        $disk = app(WgwStorage::class)->files();
        $homes = ['users/bob', 'users/alice', 'groups/team'];
        $live = JmapFileNode::query()->whereNull('deleted_at')->whereNotNull('parent_node_id')->orderBy('id')->get();
        $node = $live->isEmpty() ? null : $live[mt_rand(0, $live->count() - 1)];
        $home = $homes[mt_rand(0, 2)];
        $choice = mt_rand(0, 9);
        if ($node === null || $choice < 3) {
            $this->addFile("{$home}/".(mt_rand(0, 1) === 1 ? "d{$serial}/sub/" : '')."n{$serial}.txt");

            return;
        }
        $key = (string) $node->storage_key;
        if ($choice < 5) {
            if (! $node->is_dir) {
                $this->index()->recordContentWrite($key, hash('sha256', (string) $serial), null, WriteKind::Outside);
            }
        } elseif ($choice < 6) {
            $node->is_dir ? $disk->deleteDirectory($key) : $disk->delete($key);
            $this->index()->recordDelete($key);
        } elseif ($choice < 7 && $node->is_dir) {
            File::copyDirectory($disk->path($key), $disk->path("{$home}/c{$serial}"));
            $this->index()->recordCopy($key, "{$home}/c{$serial}");
        } else {
            $this->move($key, "{$home}/m{$serial}".($node->is_dir ? '' : '.txt'));
        }
    }
}
