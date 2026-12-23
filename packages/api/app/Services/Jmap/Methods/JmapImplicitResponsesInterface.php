<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

/**
 * A method that adds responses after its own under the same call id, as
 * RFC 8621 §7.5 asks of EmailSubmission/set: its onSuccessUpdateEmail /
 * onSuccessDestroyEmail produce an implicit Email/set response.
 */
interface JmapImplicitResponsesInterface
{
    /**
     * The responses the last handle() call produced, then forgotten.
     *
     * @return list<array{0: string, 1: array<string, mixed>}>
     */
    public function takeImplicitResponses(): array;
}
