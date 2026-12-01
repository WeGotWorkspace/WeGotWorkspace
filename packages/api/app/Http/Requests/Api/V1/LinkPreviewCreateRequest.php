<?php

declare(strict_types=1);

namespace App\Http\Requests\Api\V1;

use App\Services\LinkPreviews\LinkPreviewService;
use Illuminate\Foundation\Http\FormRequest;

final class LinkPreviewCreateRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    /** @return array<string, mixed> */
    public function rules(): array
    {
        return [
            'url' => ['required', 'string', 'max:'.LinkPreviewService::MAX_URL_LENGTH],
        ];
    }

    public function url(): string
    {
        $url = $this->validated()['url'] ?? '';

        return is_string($url) ? $url : '';
    }
}
