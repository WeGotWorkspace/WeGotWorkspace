<?php

declare(strict_types=1);

namespace App\Http\Requests\Api\V1;

use App\Services\Tasks\Conversion\TaskRelatedTo;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

/**
 * PATCH body for partial Task updates.
 */
final class TaskPatchRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    /**
     * @return array<string, mixed>
     */
    public function rules(): array
    {
        return array_merge($this->writableFieldRules(), [
            '@type' => ['prohibited'],
            'id' => ['prohibited'],
            'taskListId' => ['prohibited'],
            'taskListIds' => ['prohibited'],
            'isDraft' => ['prohibited'],
            'uid' => ['prohibited'],
        ]);
    }

    /**
     * @return array<string, mixed>
     */
    private function writableFieldRules(): array
    {
        return [
            'title' => ['sometimes', 'string', 'min:1', 'max:4096'],
            'description' => ['sometimes', 'nullable', 'string', 'max:8192'],
            'start' => ['sometimes', 'nullable', 'string'],
            'due' => ['sometimes', 'nullable', 'string'],
            'completed' => ['sometimes', 'nullable', 'string'],
            'workflowStatus' => [
                'sometimes',
                'nullable',
                'string',
                Rule::in(['needs-action', 'in-process', 'completed', 'cancelled', 'pending', 'failed']),
            ],
            'progress' => ['sometimes', 'nullable', 'integer', 'min:0', 'max:100'],
            // The task's place among its siblings (0 = none); one drop on a board writes one task.
            'sortOrder' => ['sometimes', 'integer', 'min:0', 'max:999999999999999'],
            'priority' => ['sometimes', 'nullable', 'integer', 'min:0', 'max:9'],
            'categories' => ['sometimes', 'array'],
            'categories.*' => ['string', 'max:255'],
            'privacy' => [
                'sometimes',
                'nullable',
                'string',
                Rule::in(['public', 'private', 'secret']),
            ],
            'recurrenceRules' => ['sometimes', 'array'],
            'excludedRecurrenceDates' => ['sometimes', 'array'],
            'recurrenceOverrides' => ['sometimes', 'array'],
            'alerts' => ['sometimes', 'nullable', 'array'],
            'showWithoutTime' => ['sometimes', 'boolean'],
            'timeZone' => ['sometimes', 'nullable', 'string', 'max:255'],
            'participants' => ['sometimes', 'array'],
            'icsProps' => ['sometimes', 'array'],
            // Subtask links (#1415): the whole map, checked as one value.
            'relatedTo' => ['sometimes', 'nullable', function (string $attribute, mixed $value, \Closure $fail): void {
                $error = TaskRelatedTo::validationError($value, null);
                if ($error !== null) {
                    $fail($error);
                }
            }],
        ];
    }
}
