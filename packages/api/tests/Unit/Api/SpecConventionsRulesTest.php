<?php

declare(strict_types=1);

namespace Tests\Unit\Api;

use PHPUnit\Framework\TestCase;
use Tests\Support\Contract\SpecConventions;

/**
 * Each OpenAPI convention rule (#3084) catches what it is for, and passes a
 * clean operation.
 */
final class SpecConventionsRulesTest extends TestCase
{
    private const ERROR = ['content' => ['application/problem+json' => ['schema' => ['$ref' => '#/components/schemas/ProblemDetails']]]];

    public function test_a_clean_operation_breaks_no_rule(): void
    {
        $violations = $this->check([
            '/tasks/items' => ['get' => [
                'operationId' => 'listTasks',
                'responses' => [
                    '200' => $this->json(['type' => 'object', 'properties' => [
                        'list' => ['type' => 'array', 'items' => ['$ref' => '#/components/schemas/Task']],
                        'nextCursor' => ['type' => ['string', 'null']],
                    ]]),
                    '404' => ['$ref' => '#/components/responses/NotFound'],
                ],
            ]],
            '/tasks/items/{taskId}' => ['patch' => [
                'operationId' => 'updateTask',
                'parameters' => [['in' => 'header', 'name' => 'If-Match', 'schema' => ['type' => 'string']]],
                'responses' => ['204' => ['description' => 'Saved'], '412' => self::ERROR, '409' => ['description' => 'Conflict', 'content' => ['application/problem+json' => ['schema' => ['allOf' => [['$ref' => '#/components/schemas/ProblemDetails']]]]]]],
            ]],
        ]);

        $this->assertSame(array_fill_keys(array_keys(SpecConventions::RULES), []), $violations);
    }

    public function test_each_rule_names_what_breaks_it(): void
    {
        $violations = $this->check([
            '/tasks/items' => ['get' => [
                'responses' => [
                    '200' => $this->json(['type' => 'object', 'properties' => ['tasks' => ['type' => 'array', 'items' => ['$ref' => '#/components/schemas/Task']]]]),
                    '403' => ['description' => 'No body'],
                    '404' => $this->json(['type' => 'object', 'properties' => ['message' => ['type' => 'string']]]),
                ],
            ]],
            '/tasks/items/{taskId}' => [
                'get' => ['operationId' => 'getTask', 'responses' => ['200' => ['description' => 'No schema']]],
                'delete' => ['operationId' => 'getTask', 'responses' => ['204' => ['description' => 'Gone'], '412' => self::ERROR]],
            ],
        ], workflowStatusHasEnum: false, titleNullable: true);

        $this->assertSame([
            'operation-id' => ['DELETE /tasks/items/{taskId}', 'GET /tasks/items'],
            'response-schema' => ['GET /tasks/items/{taskId} 200'],
            'error-schema' => ['GET /tasks/items 403', 'GET /tasks/items 404'],
            'precondition-header' => ['DELETE /tasks/items/{taskId}'],
            'list-key' => ['GET /tasks/items'],
            'enum' => ['Task.workflowStatus'],
            'enum-case' => [],
            'nullable' => ['Task.title'],
            'path-parameter' => [],
            'date-time' => [],
            'data-wrapper' => [],
            'camel-case' => [],
            'paging' => [],
            'status-code' => [],
        ], $violations);
    }

    public function test_a_status_code_says_what_happened(): void
    {
        $ok = ['description' => 'OK', 'content' => ['application/json' => ['schema' => ['$ref' => '#/components/schemas/OkResponse']]]];

        $violations = $this->check([
            '/tasks/items' => ['post' => ['operationId' => 'createTask', 'responses' => ['200' => $this->json(['$ref' => '#/components/schemas/Task'])]]],
            '/tasks/items/{taskId}' => [
                'delete' => ['operationId' => 'deleteTask', 'responses' => ['200' => $ok]],
                'put' => ['operationId' => 'replaceTask', 'responses' => ['200' => $this->json(['type' => 'object', 'properties' => ['ok' => ['type' => 'boolean']]])]],
            ],
            '/tasks/lists' => ['post' => ['operationId' => 'createTaskList', 'responses' => ['201' => $this->json(['$ref' => '#/components/schemas/Task'])]]],
            '/tasks/lists/{taskListId}' => ['delete' => ['operationId' => 'deleteTaskList', 'responses' => ['204' => ['description' => 'Gone']]]],
            '/auth/token' => ['post' => ['operationId' => 'createAuthToken', 'responses' => ['200' => $this->json(['type' => 'object'])]]],
            '/admin/things' => ['post' => ['operationId' => 'createAdminThing', 'responses' => ['204' => ['description' => 'Done']]]],
            '/admin/search/jobs' => ['post' => ['operationId' => 'startSearchJob', 'responses' => ['200' => $this->json(['type' => 'object'])]]],
            '/admin/update-jobs' => ['post' => ['operationId' => 'startUpdateJob', 'responses' => ['202' => $this->json(['type' => 'object'])]]],
        ]);

        $this->assertSame([
            'DELETE /tasks/items/{taskId} 200 OkResponse',
            'POST /admin/search/jobs job start without 202',
            'POST /admin/things create without 201',
            'POST /tasks/items create without 201',
            'PUT /tasks/items/{taskId} 200 ok-only body',
        ], $violations['status-code']);
    }

    public function test_a_success_body_drops_ok_next_to_its_data(): void
    {
        $okAndSaved = $this->json(['type' => 'object', 'properties' => ['ok' => ['type' => 'boolean'], 'saved' => ['type' => 'array']]]);
        $violations = $this->check([
            '/admin/settings' => ['put' => ['operationId' => 'replaceAdminSettings', 'responses' => ['200' => $okAndSaved]]],
            '/installer/action' => ['post' => ['operationId' => 'runInstallerAction', 'responses' => ['200' => $okAndSaved]]],
            '/admin/settings/state' => ['get' => ['operationId' => 'getSettingsState', 'responses' => ['200' => $this->json(['type' => 'object', 'properties' => ['saved' => ['type' => 'array']]])]]],
        ]);

        $this->assertSame(['PUT /admin/settings 200 ok field'], $violations['status-code']);
    }

    public function test_a_single_resource_comes_back_without_a_data_wrapper(): void
    {
        $share = ['type' => 'object', 'properties' => ['id' => ['type' => 'string']]];
        $violations = $this->check([
            '/files/shares/{shareId}' => [
                'get' => ['operationId' => 'getShare', 'responses' => ['200' => $this->json(['type' => 'object', 'properties' => ['data' => $share]])]],
                'patch' => ['operationId' => 'updateShare', 'responses' => ['200' => $this->json(['type' => 'object', 'properties' => [
                    'id' => ['type' => 'string'],
                    'data' => $share + ['deprecated' => true],
                ]])]],
            ],
            '/notifications/{notificationId}/ack' => ['post' => ['operationId' => 'ackNotification', 'responses' => ['200' => $this->json(['type' => 'object', 'properties' => [
                'id' => ['type' => 'string'],
                'data' => ['type' => ['object', 'null']],
            ]])]]],
        ]);

        $this->assertSame(['GET /files/shares/{shareId} 200'], $violations['data-wrapper']);
    }

    public function test_a_list_pages_with_a_cursor_and_a_feed_says_whether_more_changes_wait(): void
    {
        $query = fn (string $name, bool $deprecated = false): array => ['name' => $name, 'in' => 'query', 'schema' => ['type' => 'string']] + ($deprecated ? ['deprecated' => true] : []);
        $violations = $this->check([
            '/search/results' => ['get' => [
                'operationId' => 'listSearchResults',
                'parameters' => [$query('cursor'), $query('offset')],
                'responses' => ['200' => $this->json(['type' => 'object', 'properties' => [
                    'list' => ['type' => 'array', 'items' => ['type' => 'object']],
                    'nextCursor' => ['type' => ['string', 'null']],
                    'hasMore' => ['type' => 'boolean'],
                ]])],
            ]],
            '/files/versions' => ['get' => [
                'operationId' => 'listFileVersions',
                'parameters' => [$query('cursor'), $query('before', true)],
                'responses' => ['200' => $this->json(['type' => 'object', 'properties' => [
                    'list' => ['type' => 'array', 'items' => ['type' => 'object']],
                    'nextCursor' => ['type' => ['string', 'null']],
                    'nextBefore' => ['type' => ['string', 'null'], 'deprecated' => true],
                ]])],
            ]],
            '/tasks/tasklists/changes' => ['get' => [
                'operationId' => 'listTaskListChanges',
                'parameters' => [$query('since')],
                'responses' => ['200' => $this->json(['type' => 'object', 'properties' => [
                    'oldState' => ['type' => 'string'],
                    'newState' => ['type' => 'string'],
                ]])],
            ]],
            '/notes/items/changes' => ['get' => [
                'operationId' => 'listNoteChanges',
                'parameters' => [$query('since')],
                'responses' => ['200' => $this->json(['type' => 'object', 'properties' => [
                    'newState' => ['type' => 'string'],
                    'hasMoreChanges' => ['type' => 'boolean'],
                ]])],
            ]],
        ]);

        $this->assertSame([
            'GET /search/results 200 hasMore',
            'GET /search/results query offset',
            'GET /tasks/tasklists/changes 200 without hasMoreChanges',
        ], $violations['paging']);
    }

    public function test_a_field_name_is_camel_case(): void
    {
        $doc = [
            'paths' => [
                '/search/results' => ['get' => [
                    'operationId' => 'listSearchResults',
                    'parameters' => [
                        ['name' => 'pathPrefix', 'in' => 'query', 'schema' => ['type' => 'string']],
                        ['name' => 'path_prefix', 'in' => 'query', 'schema' => ['type' => 'string']],
                        ['name' => 'modified_from', 'in' => 'query', 'deprecated' => true, 'schema' => ['type' => 'string']],
                        ['name' => 'If-None-Match', 'in' => 'header', 'schema' => ['type' => 'string']],
                    ],
                    'responses' => ['204' => ['description' => 'Done']],
                ]],
            ],
            'components' => ['schemas' => [
                'Installer' => ['type' => 'object', 'properties' => [
                    'dbDriver' => ['type' => 'string'],
                    'db_driver' => ['type' => 'string', 'deprecated' => true],
                    'base_uri' => ['type' => 'string'],
                    'db' => ['type' => 'object', 'properties' => ['mysql_host' => ['type' => 'string']]],
                ]],
                'Token' => ['type' => 'object', 'properties' => [
                    'access_token' => ['type' => 'string'],
                    'refresh_token' => ['type' => 'string'],
                    'expires_in' => ['type' => 'integer'],
                    'refresh_expires_in' => ['type' => 'integer'],
                ]],
            ]],
        ];

        $this->assertSame([
            'GET /search/results query path_prefix',
            'Installer.base_uri',
            'Installer.db.mysql_host',
            'Token.refresh_expires_in',
        ], (new SpecConventions($doc))->violations()['camel-case']);
    }

    public function test_own_enum_values_are_snake_case_and_standard_or_deprecated_ones_pass(): void
    {
        $violations = $this->check([
            '/shares' => ['get' => [
                'operationId' => 'listShares',
                'parameters' => [
                    ['name' => 'kind', 'in' => 'query', 'schema' => ['type' => 'string', 'enum' => ['groupOnly', 'group_only']]],
                    ['name' => 'status', 'in' => 'query', 'deprecated' => true, 'schema' => ['type' => 'string', 'enum' => ['active', 'CANCELLED']]],
                ],
                'responses' => ['200' => $this->json(['type' => 'object', 'properties' => ['list' => ['type' => 'array', 'items' => ['type' => 'object', 'properties' => [
                    'method' => ['type' => 'string', 'enum' => ['deleteInvite', 'patch_share_with', 'ice-batch', 'read/write']],
                    'itip' => ['type' => 'string', 'enum' => ['REQUEST', 'needs-action', 'image/png', '/drive']],
                    'old' => ['type' => 'string', 'enum' => ['FINAL'], 'deprecated' => true],
                ]]]]])],
            ]],
        ]);

        $this->assertSame([
            'GET /shares 200.list[].method deleteInvite',
            'GET /shares 200.list[].method ice-batch',
            'GET /shares 200.list[].method read/write',
            'GET /shares ?kind groupOnly',
        ], $violations['enum-case']);
    }

    public function test_a_time_is_an_iso_string_with_the_date_time_format(): void
    {
        $doc = [
            'paths' => [],
            'components' => ['schemas' => [
                'Entry' => ['type' => 'object', 'properties' => [
                    'createdAt' => ['type' => 'string', 'format' => 'date-time'],
                    'editedAt' => ['type' => ['string', 'null']],
                    'modifiedAt' => ['type' => 'integer'],
                    'time' => ['type' => 'integer', 'deprecated' => true],
                    'updated' => ['type' => 'string'],
                    'expiresIn' => ['type' => 'integer'],
                    'birthday' => ['type' => 'string', 'format' => 'date'],
                ]],
            ]],
        ];

        $this->assertSame(['Entry.editedAt', 'Entry.modifiedAt', 'Entry.updated'], (new SpecConventions($doc))->violations()['date-time']);
    }

    public function test_a_start_end_or_due_says_which_kind_of_time_it_is(): void
    {
        $doc = [
            'paths' => [],
            'components' => ['schemas' => [
                'Event' => ['type' => 'object', 'properties' => [
                    'start' => ['$ref' => '#/components/schemas/JmapLocalDateTime'],
                    'end' => ['type' => 'string'],
                    'due' => ['anyOf' => [['$ref' => '#/components/schemas/JmapLocalDateTime'], ['type' => 'null']]],
                ]],
                'Notice' => ['type' => 'object', 'properties' => [
                    'start' => ['type' => ['string', 'null'], 'format' => 'date-time'],
                    'due' => ['type' => ['string', 'null']],
                ]],
                'Day' => ['type' => 'object', 'properties' => [
                    'start' => ['type' => 'string', 'pattern' => '^\\d{2}:\\d{2}$'],
                ]],
            ]],
        ];

        $this->assertSame(['Event.end', 'Notice.due'], (new SpecConventions($doc))->violations()['date-time']);
    }

    public function test_a_time_reference_points_at_a_time(): void
    {
        $doc = [
            'paths' => [],
            'components' => ['schemas' => [
                'Clock' => ['type' => 'string', 'pattern' => '^\\d{2}:\\d{2}$'],
                'Label' => ['type' => 'object', 'properties' => ['text' => ['type' => 'string']]],
                'Slot' => ['type' => 'object', 'properties' => [
                    'start' => ['$ref' => '#/components/schemas/Clock'],
                    'end' => ['$ref' => '#/components/schemas/Label'],
                    'due' => ['allOf' => [['$ref' => '#/components/schemas/JmapUTCDateTime']]],
                ]],
                'Window' => ['type' => 'object', 'properties' => [
                    'start' => ['anyOf' => [['type' => 'string', 'format' => 'date-time'], ['type' => 'null']]],
                    'end' => ['anyOf' => [['$ref' => '#/components/schemas/Label'], ['type' => 'null']]],
                ]],
                'JmapUTCDateTime' => ['type' => 'string', 'format' => 'date-time'],
            ]],
        ];

        $this->assertSame(['Slot.end', 'Window.end'], (new SpecConventions($doc))->violations()['date-time']);
    }

    public function test_a_completed_time_is_a_date_time(): void
    {
        $doc = [
            'paths' => [],
            'components' => ['schemas' => [
                'Task' => ['type' => 'object', 'properties' => [
                    'completed' => ['type' => ['string', 'null']],
                ]],
                'Done' => ['type' => 'object', 'properties' => [
                    'completed' => ['type' => ['string', 'null'], 'format' => 'date-time'],
                ]],
                'Progress' => ['type' => 'object', 'properties' => [
                    'completed' => ['type' => 'integer'],
                ]],
            ]],
        ];

        $this->assertSame(['Task.completed'], (new SpecConventions($doc))->violations()['date-time']);
    }

    public function test_a_path_parameter_is_named_after_its_thing(): void
    {
        $op = fn (string $id): array => ['get' => ['operationId' => $id, 'responses' => ['204' => ['description' => 'Done']]]];
        $violations = $this->check([
            '/projects/{project}' => $op('getProject'),
            '/notifications/{id}/ack' => $op('ackNotification'),
            '/projects/{projectId}/collaborators/{username}' => $op('getCollaborator'),
            '/teams/{teamSlug}/members' => $op('listTeamMembers'),
            '/calendars/feeds/{token}' => $op('getCalendarFeed'),
        ]);

        $this->assertSame(['/notifications/{id}/ack id', '/projects/{project} project'], $violations['path-parameter']);
    }

    public function test_a_single_resource_with_one_array_field_is_not_a_list(): void
    {
        $violations = $this->check([
            '/calendars/working-hours' => ['get' => [
                'operationId' => 'getWorkingHours',
                'responses' => ['200' => $this->json(['type' => 'object', 'properties' => [
                    'days' => ['type' => 'array', 'items' => ['type' => 'object']],
                    'theme' => ['type' => 'string'],
                ]])],
            ]],
        ]);

        $this->assertSame([], $violations['list-key']);
    }

    public function test_a_list_wrapped_in_data_with_sibling_fields_is_flagged(): void
    {
        $violations = $this->check([
            '/files/versions' => ['get' => [
                'operationId' => 'listFileVersions',
                'responses' => ['200' => $this->json(['type' => 'object', 'properties' => ['data' => [
                    'type' => 'object',
                    'properties' => [
                        'versions' => ['type' => 'array', 'items' => ['type' => 'object']],
                        'nextBefore' => ['type' => 'string'],
                        'principal' => ['type' => 'object'],
                    ],
                ]]])],
            ]],
        ]);

        $this->assertSame(['GET /files/versions'], $violations['list-key']);
    }

    public function test_shrinking_the_baseline_drops_fixed_entries_and_refuses_new_breaks(): void
    {
        $shrunk = SpecConventions::shrink(
            ['operation-id' => ['GET /fixed', 'GET /old']],
            ['operation-id' => ['GET /new', 'GET /old'], 'enum' => ['Task.status']],
        );

        $this->assertSame(['operation-id' => ['GET /old'], 'enum' => []], $shrunk);
    }

    public function test_a_deprecated_old_key_next_to_list_counts_only_list(): void
    {
        $array = ['type' => 'array', 'items' => ['$ref' => '#/components/schemas/Task']];
        $violations = $this->check([
            '/tasks/items' => ['get' => ['operationId' => 'listTasks', 'responses' => ['200' => $this->json(['type' => 'object', 'properties' => [
                'list' => $array,
                'tasks' => $array + ['deprecated' => true],
            ]])]]],
            '/tasks/lists' => ['get' => ['operationId' => 'listTaskLists', 'responses' => ['200' => $this->json(['type' => 'object', 'properties' => [
                'lists' => $array,
                'list' => $array + ['deprecated' => true],
            ]])]]],
        ]);

        $this->assertSame(['GET /tasks/lists'], $violations['list-key']);
    }

    public function test_problem_details_count_as_the_error_body_only_as_problem_json(): void
    {
        $problem = fn (array $schema): array => ['description' => 'Problem', 'content' => ['application/problem+json' => ['schema' => $schema]]];
        $violations = $this->check([
            '/jmap' => ['post' => [
                'operationId' => 'callJmap',
                'responses' => [
                    '204' => ['description' => 'Done'],
                    '400' => $problem(['$ref' => '#/components/schemas/ProblemDetails']),
                    '413' => $problem(['allOf' => [['$ref' => '#/components/schemas/ProblemDetails'], ['type' => 'object']]]),
                    '404' => $problem(['type' => 'object']),
                    '409' => $this->json(['$ref' => '#/components/schemas/ProblemDetails']),
                    '422' => $problem(['$ref' => '#/components/schemas/Error']),
                    '401' => $this->json(['$ref' => '#/components/schemas/Error']),
                ],
            ]],
        ]);

        // The old { error, code } body on application/json no longer counts (#3142).
        $this->assertSame(['POST /jmap 401', 'POST /jmap 404', 'POST /jmap 409', 'POST /jmap 422'], $violations['error-schema']);
    }

    public function test_the_openapi_3_0_nullable_keyword_is_named_wherever_it_hides(): void
    {
        $violations = $this->check([
            '/tasks/items/{taskId}' => ['get' => [
                'operationId' => 'getTask',
                'responses' => ['200' => $this->json(['type' => 'object', 'properties' => [
                    'note' => ['type' => 'string', 'nullable' => true],
                    'tags' => ['type' => 'array', 'items' => ['type' => 'string', 'nullable' => true]],
                    'due' => ['type' => ['string', 'null']],
                ]])],
            ]],
        ], titleNullable: true);

        $this->assertSame([
            'GET /tasks/items/{taskId} 200.note',
            'GET /tasks/items/{taskId} 200.tags[]',
            'Task.title',
        ], $violations['nullable']);
    }

    /**
     * @param  array<string, mixed>  $paths
     * @return array<string, list<string>>
     */
    private function check(array $paths, bool $workflowStatusHasEnum = true, bool $titleNullable = false): array
    {
        return (new SpecConventions([
            'paths' => $paths,
            'components' => [
                'schemas' => [
                    'Error' => ['type' => 'object'],
                    'ProblemDetails' => ['type' => 'object'],
                    'Task' => ['type' => 'object', 'properties' => [
                        'title' => $titleNullable ? ['type' => 'string', 'nullable' => true] : ['type' => 'string'],
                        'workflowStatus' => $workflowStatusHasEnum ? ['type' => 'string', 'enum' => ['todo', 'done']] : ['type' => 'string'],
                    ]],
                ],
                'responses' => ['NotFound' => self::ERROR],
            ],
        ]))->violations();
    }

    /**
     * @param  array<string, mixed>  $schema
     * @return array<string, mixed>
     */
    private function json(array $schema): array
    {
        return ['description' => 'Body', 'content' => ['application/json' => ['schema' => $schema]]];
    }
}
