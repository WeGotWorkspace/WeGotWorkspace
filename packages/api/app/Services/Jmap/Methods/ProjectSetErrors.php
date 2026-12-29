<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Services\Jmap\JmapSetErrors;

/**
 * SetErrors of Project/set and ProjectCollaborator/set (#3226). The Projects services answer with
 * the REST error codes; each becomes an RFC 8620 SetError type, and `wgw:reason` keeps the code,
 * so a client tells "archived" from "default Project" without parsing the description.
 */
final class ProjectSetErrors
{
    /** Refusals the REST routes answered with 409: the object is in a state that refuses the write. */
    private const CONFLICTS = [
        'archived',
        'default_project',
        'not_archived',
        'purge_in_progress',
        'already_member',
        'already_collaborator',
        'local_user',
        'blocked',
    ];

    /** @return array<string, mixed> */
    public static function from(ApiHttpException $e): array
    {
        $code = (string) $e->errorCode();
        if (in_array($code, self::CONFLICTS, true)) {
            $error = ['type' => 'forbidden', 'description' => $e->getMessage()];
        } elseif ($code === 'throttled') {
            $error = ['type' => 'rateLimit', 'description' => $e->getMessage()];
        } else {
            $error = JmapSetErrors::fromApiException($e);
        }
        $error['wgw:reason'] = $code;

        return $error;
    }
}
