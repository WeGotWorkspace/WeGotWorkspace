import { useEffect, useRef, type ReactNode } from "react";
import { MeetSelfPreviewPiP } from "@/meet-core/src/meet-self-preview-pip";
import { meetLabels } from "@/meet-core/src/meet-labels";
import { MeetCallScrollGrid } from "@/meet-core/src/meet-call-scroll-grid";
import "@/meet-core/src/meet-call-phone-grid.css";

export type MeetCallPhoneGridSelf = {
  name: string;
  stream: MediaStream | null;
  videoOn: boolean;
  micOn: boolean;
};

export type MeetCallPhoneGridProps = {
  /** Every remote person, in order (the speaker and the pinned person first). */
  shown: readonly string[];
  /** The self view: the call's draggable picture, small over the grid. */
  self: MeetCallPhoneGridSelf;
  renderTile: (id: string) => ReactNode;
  /** The user scrolled or touched the grid. */
  onActivity?: () => void;
};

const ignore = () => {};

/**
 * The self view on a phone: the call's draggable picture (no second self-view
 * component), without the browser's own picture-in-picture, snapping to a
 * corner. Its shape follows the camera.
 */
function MeetPhoneSelfView({ name, stream, videoOn, micOn }: MeetCallPhoneGridSelf) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const node = videoRef.current;
    if (!node || !videoOn) return;
    node.srcObject = stream;
    return () => {
      node.srcObject = null;
    };
  }, [stream, videoOn]);
  return (
    <MeetSelfPreviewPiP
      name={name}
      label={meetLabels.youLabel}
      videoOn={videoOn && stream !== null}
      micOn={micOn}
      videoRef={videoRef}
      onInfo={ignore}
      onError={ignore}
      systemPip={false}
      snapToCorner
      initialCorner="bottom-right"
    />
  );
}

/**
 * The call grid on a phone (Wouter's layout): the shared scrolling grid
 * (`MeetCallScrollGrid`) in two columns of 2:3 tiles, about two full rows and
 * part of the next in view, scrolling under the call controls. Video fills
 * its tile (cover). The self view is the call's draggable picture over the
 * grid, kept clear of the controls.
 */
export function MeetCallPhoneGrid({ shown, self, renderTile, onActivity }: MeetCallPhoneGridProps) {
  return (
    <div className="meet-call-phone">
      <MeetCallScrollGrid
        ids={shown}
        renderTile={renderTile}
        className="meet-call-phone__grid"
        itemClassName="meet-call-phone__item"
        onActivity={onActivity}
      />
      {/* The self view moves within the stage above the call controls. */}
      <div className="meet-call-phone__pip-area">
        <MeetPhoneSelfView {...self} />
      </div>
    </div>
  );
}
