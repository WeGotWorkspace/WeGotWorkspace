<?php

declare(strict_types=1);

namespace Tests\Architecture;

use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\Contract\SpecConventions;
use Tests\Support\OpenApiContract;
use Tests\TestCase;

/**
 * Every operation in the served OpenAPI document follows the conventions
 * (#3084, decided in #3085). Breaks that existed when a rule came in sit in
 * spec-conventions-baseline.json; that list may only shrink, so a new
 * operation has to be clean and a fixed one has to leave the baseline.
 */
final class SpecConventionsTest extends TestCase
{
    private const DOC = '.agents/skills/api/rest-design.md#conventions-decided-in-3085';

    /** @var array<string, list<string>>|null */
    private static ?array $violations = null;

    /**
     * @return array<string, array{0: string}>
     */
    public static function rules(): array
    {
        $rules = [];
        foreach (array_keys(SpecConventions::RULES) as $rule) {
            $rules[$rule] = [$rule];
        }

        return $rules;
    }

    #[DataProvider('rules')]
    public function test_no_operation_breaks_the_rule_unless_the_baseline_lists_it(string $rule): void
    {
        $found = self::violations()[$rule];
        $baseline = $this->baseline()[$rule] ?? [];

        $new = array_values(array_diff($found, $baseline));
        $this->assertSame([], $new, sprintf(
            "OpenAPI rule \"%s\" is broken by:\n  %s\n\nFix: %s\nSee %s.",
            $rule,
            implode("\n  ", $new),
            SpecConventions::RULES[$rule],
            self::DOC,
        ));

        $fixed = array_values(array_diff($baseline, $found));
        $this->assertSame([], $fixed, sprintf(
            "These no longer break OpenAPI rule \"%s\"; take them out of the baseline so they stay fixed:\n  %s\n\nRun: php scripts/spec-conventions.php --write-baseline",
            $rule,
            implode("\n  ", $fixed),
        ));
    }

    public function test_the_baseline_names_only_known_rules(): void
    {
        $this->assertSame([], array_values(array_diff(array_keys($this->baseline()), array_keys(SpecConventions::RULES))));
    }

    /**
     * @return array<string, list<string>>
     */
    private static function violations(): array
    {
        return self::$violations ??= (new SpecConventions(OpenApiContract::loadSpec()))->violations();
    }

    /**
     * @return array<string, list<string>>
     */
    private function baseline(): array
    {
        $baseline = json_decode((string) file_get_contents(SpecConventions::BASELINE), true);
        $this->assertIsArray($baseline, SpecConventions::BASELINE.' is not JSON');

        return $baseline;
    }
}
