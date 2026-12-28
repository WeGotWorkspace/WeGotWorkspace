import type { ReactNode } from "react";
import { ConsentPage } from "@/consent-page/src/consent-page";

/** Catalog twin of `resources/views/mcp/disabled.blade.php`. */
export function AssistantsDisabledPage(): ReactNode {
  return (
    <ConsentPage title="Connected assistants are turned off">
      <p className="consent-page__problem" role="alert">
        Your administrator has disabled MCP access on this instance. Ask them to turn on Connected
        assistants in Admin if you need to connect Claude, ChatGPT, or Mistral.
      </p>
    </ConsentPage>
  );
}
