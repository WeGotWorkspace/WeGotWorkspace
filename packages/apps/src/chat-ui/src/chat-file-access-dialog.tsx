import { useState } from "react";
import { Button } from "@/button/src/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { ShareAccessRow } from "@/share-ui/share-access-row";
import { SharePermissionSelect } from "@/share-ui/share-permission-select";
import { SharePrincipalMark } from "@/share-ui/share-principal-mark";
import { NOTES_SHARE_UI_PERMISSIONS, type ShareUIPermission } from "@/lib/sharing/share-access-map";
import { chatUiLabels } from "@/chat-ui/src/chat-labels";
import "@/chat-ui/src/chat-file-access-dialog.css";

export type ChatFileAccessLevel = Extract<ShareUIPermission, "view" | "edit">;

export type ChatFileAccessPerson = { username: string; displayName: string };

export type ChatFileAccessProps = {
  open: boolean;
  fileNames: readonly string[];
  /** Team channel: one choice for the whole Team. */
  team?: { name: string };
  /** DM or personal channel: a choice per person. */
  people?: readonly ChatFileAccessPerson[];
  onCancel: () => void;
  /** Team: `{ team: level }`. People: one level per username. */
  onConfirm: (
    choice: { team: ChatFileAccessLevel } | { people: Record<string, ChatFileAccessLevel> },
  ) => void;
};

const LEVELS = NOTES_SHARE_UI_PERMISSIONS;

function asLevel(value: ShareUIPermission | "none"): ChatFileAccessLevel {
  return value === "edit" ? "edit" : "view";
}

/**
 * Shown when sending would leave someone unable to open an attached file. Team channel:
 * one row for the Team. DM or personal channel: a row per person. Cancel sends nothing and changes no access.
 */
export function ChatFileAccessDialog({
  open,
  fileNames,
  team,
  people = [],
  onCancel,
  onConfirm,
}: ChatFileAccessProps) {
  const [teamLevel, setTeamLevel] = useState<ChatFileAccessLevel>("view");
  const [perPerson, setPerPerson] = useState<Record<string, ChatFileAccessLevel>>({});

  const levelOf = (username: string): ChatFileAccessLevel => perPerson[username] ?? "view";

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{chatUiLabels.fileAccessTitle(fileNames.length)}</DialogTitle>
          <DialogDescription>
            {team ? chatUiLabels.fileAccessTeam(team.name) : chatUiLabels.fileAccessPeople}
          </DialogDescription>
        </DialogHeader>

        <div className="chat-file-access">
          <p className="chat-file-access__files" title={fileNames.join(", ")}>
            {fileNames.length === 1 ? fileNames[0] : `${fileNames[0]} +${fileNames.length - 1}`}
          </p>

          {team ? (
            <div className="chat-file-access__rows">
              <ShareAccessRow
                mark={<SharePrincipalMark principalType="group" displayName={team.name} />}
                title={team.name}
                trailing={
                  <SharePermissionSelect
                    value={teamLevel}
                    permissions={LEVELS}
                    onChange={(next) => setTeamLevel(asLevel(next))}
                  />
                }
              />
            </div>
          ) : (
            <div className="chat-file-access__rows">
              {people.map((person) => (
                <ShareAccessRow
                  key={person.username}
                  mark={
                    <SharePrincipalMark principalType="user" displayName={person.displayName} />
                  }
                  title={person.displayName}
                  subtitle={person.username}
                  trailing={
                    <SharePermissionSelect
                      value={levelOf(person.username)}
                      permissions={LEVELS}
                      onChange={(next) =>
                        setPerPerson((prev) => ({ ...prev, [person.username]: asLevel(next) }))
                      }
                    />
                  }
                />
              ))}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            {chatUiLabels.fileAccessCancel}
          </Button>
          <Button
            variant="primary"
            onClick={() =>
              onConfirm(
                team
                  ? { team: teamLevel }
                  : {
                      people: Object.fromEntries(
                        people.map((person) => [person.username, levelOf(person.username)]),
                      ),
                    },
              )
            }
          >
            {chatUiLabels.fileAccessSend}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
