import { useEffect, useRef, useState, type ReactNode } from "react";
import { MeetSelfPreviewPiP } from "@/meet-core/src/meet-self-preview-pip";
import { UserAvatar, avatarColorForUserId } from "@/user-avatar/src/user-avatar";
import { meetLabels } from "@/meet-core/src/meet-labels";
import { MeetViewScrollRoot } from "@/meet-core/src/use-meet-view-report";
import "@/meet-core/src/meet-call-phone-grid.css";

/** Faces shown in the overflow tile's stack; the rest is the "+N". */
const OVERFLOW_FACES = 3;

export type MeetCallPhoneGridPerson = { id: string; name: string; stream: MediaStream | null };

export type MeetCallPhoneGridSelf = {
  name: string;
  stream: MediaStream | null;
  videoOn: boolean;
  micOn: boolean;
};

export type MeetCallPhoneGridProps = {
  /** Remote people with a tile, in order (the speaker and the pinned person included). */
  shown: readonly string[];
  /** Everyone else: one avatar-stack tile, audio only. */
  overflow: readonly MeetCallPhoneGridPerson[];
  /** The self view: the call's draggable picture, small over the grid. */
  self: MeetCallPhoneGridSelf;
  renderTile: (id: string) => ReactNode;
};

/**
 * Audio of a person without a tile. No video element and no view report, so
 * that sender pauses video to this viewer (#2464); the voice keeps playing.
 */
function MeetPeerAudio({ stream }: { stream: MediaStream | null }) {
  const ref = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node || !stream) return;
    node.srcObject = stream;
    void node.play().catch(() => {
      // Autoplay may resume once the user has interacted with the call.
    });
    return () => {
      node.srcObject = null;
    };
  }, [stream]);
  return <audio ref={ref} autoPlay />;
}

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
 * The call grid on a phone (Wouter's layout, minimal): two columns of 4:5
 * tiles that scroll, about two full rows and part of the next in view, at
 * most the device's tile budget of tiles, then one tile with an avatar stack
 * for everyone else. Video fills its tile (cover). The self view is the
 * call's draggable picture over the grid.
 *
 * Only what is in view costs anything: a tile scrolled away reports "not
 * shown" and its sender pauses video; a tile partly in view asks for the
 * smallest rung, and the row just below the view a tiny picture at a low
 * rate, so it is there as soon as it scrolls in (`use-meet-view-report`);
 * people in the overflow tile send audio only.
 */
export function MeetCallPhoneGrid({ shown, overflow, self, renderTile }: MeetCallPhoneGridProps) {
  const faces = overflow.slice(0, OVERFLOW_FACES);
  const more = overflow.length - faces.length;
  const [scrollRoot, setScrollRoot] = useState<HTMLUListElement | null>(null);
  return (
    <div className="meet-call-phone">
      <MeetViewScrollRoot.Provider value={scrollRoot}>
        <ul
          ref={setScrollRoot}
          className="meet-call-phone__grid"
          data-count={shown.length + (overflow.length > 0 ? 1 : 0)}
        >
          {shown.map((id) => (
            <li key={id} className="meet-call-phone__item">
              {renderTile(id)}
            </li>
          ))}
          {overflow.length > 0 ? (
            <li className="meet-call-phone__item">
              <div
                className="meet-call-phone__overflow"
                role="img"
                aria-label={meetLabels.gridOverflowLabel(overflow.length)}
              >
                <span className="meet-call-phone__faces" aria-hidden>
                  {faces.map((person) => (
                    <UserAvatar
                      key={person.id}
                      displayName={person.name}
                      compact
                      size="md"
                      color={avatarColorForUserId(person.id)}
                    />
                  ))}
                </span>
                {more > 0 ? (
                  <span className="meet-call-phone__more" aria-hidden>
                    {meetLabels.gridMore(more)}
                  </span>
                ) : null}
              </div>
              {overflow.map((person) => (
                <MeetPeerAudio key={person.id} stream={person.stream} />
              ))}
            </li>
          ) : null}
        </ul>
      </MeetViewScrollRoot.Provider>
      <MeetPhoneSelfView {...self} />
    </div>
  );
}
