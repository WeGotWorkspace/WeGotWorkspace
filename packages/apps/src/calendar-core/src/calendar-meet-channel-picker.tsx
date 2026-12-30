import { useState } from "react";
import { Hash, Plus, Video } from "lucide-react";
import { LoadingSpinner } from "@/loading-spinner/src/loading-spinner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import type { CalendarUILabels } from "@/calendar-core/src/calendar-labels";
import {
  calendarMeetPickerChannels,
  parseCalendarMeetHref,
  type CalendarMeetChannelOption,
  type CalendarMeetChannelPageSource,
} from "@/lib/meetings/calendar-meet-link";
import type { ControlSize } from "@/ui/control-size";
import { ColorSwatchTrigger } from "@/ui/color-swatch-trigger";

export type CalendarMeetChannelPickerProps = {
  labels: CalendarUILabels;
  /** One page of channels and the total; the menu asks for the next page on demand. */
  listChannels?: CalendarMeetChannelPageSource;
  disabled?: boolean;
  reserving?: boolean;
  /** Control height of the menu trigger. Default `md`. */
  size?: ControlSize;
  /** Current meeting URL; Join is enabled when non-empty. */
  meetingUrl?: string;
  workspaceOrigin?: string;
  onJoin?: (href: string) => void;
  onNewLink?: () => void;
  onPick?: (channel: CalendarMeetChannelOption) => void;
};

type ChannelLoadState =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "error" }
  | {
      phase: "ready";
      channels: CalendarMeetChannelOption[];
      /** Rows the server listed so far, and in all. */
      listed: number;
      total: number;
      /** `loading`: the next page is on its way; `error`: it failed (retry from the item). */
      more: "idle" | "loading" | "error";
    };

/**
 * Meet actions on the event form: a ghost video dropdown (like the calendar dot) to
 * join, generate an ad-hoc link or pick a `#` chat channel (lazy-loaded one page at a
 * time, the next page from a "more" item; meeting-kind collections excluded; DMs
 * already filtered upstream).
 */
export function CalendarMeetChannelPicker({
  labels,
  listChannels,
  disabled = false,
  reserving = false,
  size = "md",
  meetingUrl = "",
  workspaceOrigin = "",
  onJoin,
  onNewLink,
  onPick,
}: CalendarMeetChannelPickerProps) {
  const [state, setState] = useState<ChannelLoadState>({ phase: "idle" });

  if (!onNewLink && !listChannels) return null;

  const trimmedUrl = meetingUrl.trim();
  const canJoin = Boolean(trimmedUrl);
  const controlsDisabled = disabled || reserving;

  const loadChannels = (): void => {
    if (!listChannels) return;
    setState({ phase: "loading" });
    void listChannels({ position: 0 })
      .then((page) =>
        setState({
          phase: "ready",
          channels: calendarMeetPickerChannels(page.channels),
          listed: page.channels.length,
          total: page.total,
          more: "idle",
        }),
      )
      .catch(() => setState({ phase: "error" }));
  };

  const loadMoreChannels = (): void => {
    if (!listChannels || state.phase !== "ready" || state.more === "loading") return;
    const { channels, listed } = state;
    setState({ ...state, more: "loading" });
    void listChannels({ position: listed })
      .then((page) =>
        setState({
          phase: "ready",
          // Offset paging: a channel added between pages shifts the next one, so a row
          // can come twice. Keep the first copy (React keys stay unique).
          channels: calendarMeetPickerChannels([
            ...channels,
            ...page.channels.filter((row) => !channels.some((known) => known.id === row.id)),
          ]),
          // An empty page ends the list even if the total said otherwise.
          listed: listed + page.channels.length,
          total: page.channels.length === 0 ? listed : page.total,
          more: "idle",
        }),
      )
      .catch(() =>
        setState((prev) => (prev.phase === "ready" ? { ...prev, more: "error" } : prev)),
      );
  };

  const handleJoin = (): void => {
    if (!canJoin || !onJoin) return;
    const parsed = workspaceOrigin ? parseCalendarMeetHref(trimmedUrl, workspaceOrigin) : null;
    onJoin(parsed?.href ?? trimmedUrl);
  };

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open && listChannels && state.phase !== "ready") loadChannels();
      }}
    >
      <DropdownMenuTrigger asChild>
        <ColorSwatchTrigger
          label={labels.eventMeetAdd}
          icon={reserving ? <LoadingSpinner size="sm" /> : <Video />}
          size={size}
          disabled={controlsDisabled}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="calendar-event-dialog__meet-menu">
        {canJoin && onJoin ? (
          <>
            <DropdownMenuItem onSelect={handleJoin}>
              <Video className="size-3.5" aria-hidden />
              {labels.eventMeetJoin}
            </DropdownMenuItem>
            {onNewLink || listChannels ? <DropdownMenuSeparator /> : null}
          </>
        ) : null}
        {onNewLink ? (
          <DropdownMenuItem onSelect={() => onNewLink()}>
            <Plus className="size-3.5" aria-hidden />
            {labels.eventMeetNewLink}
          </DropdownMenuItem>
        ) : null}
        {onNewLink && listChannels ? <DropdownMenuSeparator /> : null}
        {listChannels && (state.phase === "loading" || state.phase === "idle") ? (
          <DropdownMenuItem disabled>
            <LoadingSpinner size="sm" />
            {labels.eventMeetChannelsLoading}
          </DropdownMenuItem>
        ) : null}
        {listChannels && state.phase === "error" ? (
          <DropdownMenuItem
            onSelect={(event) => {
              event.preventDefault();
              loadChannels();
            }}
          >
            {labels.eventMeetChannelsError}
          </DropdownMenuItem>
        ) : null}
        {listChannels && state.phase === "ready" && state.channels.length === 0 ? (
          <DropdownMenuItem disabled>{labels.eventMeetChannelsEmpty}</DropdownMenuItem>
        ) : null}
        {listChannels && state.phase === "ready"
          ? state.channels.map((channel) => (
              <DropdownMenuItem key={channel.id} onSelect={() => onPick?.(channel)}>
                <Hash className="size-3.5" aria-hidden />
                {channel.name}
              </DropdownMenuItem>
            ))
          : null}
        {listChannels && state.phase === "ready" && state.listed < state.total ? (
          <DropdownMenuItem
            disabled={state.more === "loading"}
            onSelect={(event) => {
              event.preventDefault();
              loadMoreChannels();
            }}
          >
            {state.more === "loading" ? <LoadingSpinner size="sm" /> : null}
            {state.more === "error" ? labels.eventMeetChannelsError : labels.eventMeetChannelsMore}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
