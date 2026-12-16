{{-- The suite callout, warning severity (`Callout` in packages/apps/src/callout). --}}
<div class="consent-notice" role="note">
    <svg class="consent-notice__icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/></svg>
    <div class="consent-notice__text">
        <strong class="consent-notice__title">{{ $title }}</strong>
        <span class="consent-notice__message">{{ $message }}</span>
    </div>
</div>
