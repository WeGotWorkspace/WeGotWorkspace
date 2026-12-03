<?php

declare(strict_types=1);

namespace Tests\Unit\Versions;

use App\Services\Versions\EditScript;
use App\Services\Versions\InvalidEditScript;
use App\Services\Versions\LineDiff;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/**
 * The shared conformance vectors (Epic #2399, spec § Edit script format). The
 * TS port runs the same file in packages/apps/src/lib/versions/line-diff.vectors.test.ts.
 */
final class LineDiffVectorsTest extends TestCase
{
    private const UNHURRIED_BUDGET_MS = 120_000;

    /** @return array<string, mixed> */
    private static function vectors(): array
    {
        $json = file_get_contents(__DIR__.'/../../fixtures/versions/line-diff-vectors.json');
        self::assertIsString($json);

        return json_decode($json, true, 512, JSON_THROW_ON_ERROR);
    }

    /** @return iterable<string, array{array<string, mixed>, array<string, int>}> */
    public static function diffVectors(): iterable
    {
        $file = self::vectors();
        foreach ($file['diff'] as $vector) {
            yield $vector['name'] => [$vector, $file['defaults']];
        }
    }

    /** @return iterable<string, array{array<string, mixed>}> */
    public static function applyVectors(): iterable
    {
        foreach (self::vectors()['apply'] as $vector) {
            yield $vector['name'] => [$vector];
        }
    }

    /**
     * @param  array<string, mixed>  $vector
     * @param  array<string, int>  $defaults
     */
    #[DataProvider('diffVectors')]
    public function test_the_diff_reproduces_the_vector_script(array $vector, array $defaults): void
    {
        // The vectors pin the edit and byte caps. The time budget is a wall-clock
        // guard, not part of the result: a slow runner (coverage) must not turn
        // a capped-but-valid diff into null.
        $script = LineDiff::script(
            $vector['base'],
            $vector['target'],
            $vector['maxEdits'] ?? $defaults['maxEdits'],
            $vector['maxDiffBytes'] ?? $defaults['maxDiffBytes'],
            max($defaults['budgetMs'], self::UNHURRIED_BUDGET_MS),
        );

        $this->assertSame($vector['script'], $script);
        if ($script !== null) {
            $this->assertSame($vector['sha256'], hash('sha256', EditScript::apply($vector['base'], $script)));
            $this->assertSame($script, EditScript::decode(EditScript::encode($script)));
        }
    }

    /** @param  array<string, mixed>  $vector */
    #[DataProvider('applyVectors')]
    public function test_the_applier_accepts_and_rejects_like_the_vector(array $vector): void
    {
        try {
            $out = EditScript::apply($vector['base'], $vector['script']);
        } catch (InvalidEditScript) {
            $this->assertFalse($vector['valid']);

            return;
        }
        $this->assertTrue($vector['valid']);
        $this->assertSame($vector['sha256'], hash('sha256', $out));
    }

    public function test_apply_stops_once_the_output_passes_the_cap(): void
    {
        $this->expectExceptionObject(InvalidEditScript::tooLarge());

        EditScript::apply('', ['v' => 1, 'ops' => [['i', [str_repeat('x', 20)."\n"]]]], 10);
    }
}
