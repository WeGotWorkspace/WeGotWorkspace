import { useEffect, useRef, useState, type ReactNode } from "react";
import { MeetSelfPreviewPiP } from "@/meet-core/src/meet-self-preview-pip";
import { meetLabels } from "@/meet-core/src/meet-labels";
import { MeetViewScrollRoot } from "@/meet-core/src/use-meet-view-report";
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
 * The call grid on a phone (Wouter's layout): two columns of 2:3 tiles that
 * scroll, one tile per person, about two full rows and part of the next in
 * view. Video fills its tile (cover). The self view is the call's draggable
 * picture over the grid.
 *
 * Only what is in view costs anything (`use-meet-view-report`): a tile in
 * view gets video for its size, a tile partly in view the smallest rung, the
 * row just below the view a tiny picture at a low rate (so it is there as
 * soon as it scrolls in), and every other tile reports "not shown": its
 * sender pauses video and the tile shows the avatar. Voices keep playing.
 */
export function MeetCallPhoneGrid({ shown, self, renderTile }: MeetCallPhoneGridProps) {
  const [scrollRoot, setScrollRoot] = useState<HTMLUListElement | null>(null);
  return (
    <div className="meet-call-phone">
      <MeetViewScrollRoot.Provider value={scrollRoot}>
        <ul ref={setScrollRoot} className="meet-call-phone__grid" data-count={shown.length}>
          {shown.map((id) => (
            <li key={id} className="meet-call-phone__item">
              {renderTile(id)}
            </li>
          ))}
        </ul>
      </MeetViewScrollRoot.Provider>
      <MeetPhoneSelfView {...self} />
    </div>
  );
}
