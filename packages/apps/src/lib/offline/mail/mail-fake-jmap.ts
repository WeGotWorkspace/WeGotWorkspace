import type { JmapEmailMeta, MailSessionAccount } from "@/lib/api/wgw/mail-jmap-mapping";
import type { JmapInvocation } from "@/lib/jmap-client/core/types";
import type { MailJmapCall } from "@/lib/offline/mail/mail-sync";

/**
 * A tiny JMAP mail server in memory for the Mail mirror's tests (#401 chunk H): one account,
 * a change log, query paging by position and anchor, `Email/set` and `EmailSubmission/set`.
 */
export type FakeSubmission = { emailId: string };

export class FakeMailServer {
  readonly accountId = "mail-1";
  readonly account: MailSessionAccount = {
    id: "mail-1",
    kind: "personal",
    teamSlug: null,
    teamName: null,
    email: "bob@example.test",
    displayName: "Bob",
  };
  /** The folder list, in the server's order; a test may remove one. */
  mailboxes = [
    { id: "inbox", name: "Inbox", role: "inbox", parentId: null },
    { id: "drafts", name: "Drafts", role: "drafts", parentId: null },
    { id: "sent", name: "Sent", role: "sent", parentId: null },
  ];
  emails = new Map<string, JmapEmailMeta>();
  bodies = new Map<string, string>();
  seq = 0;
  /** Changes older than this cannot be calculated any more. */
  floor = 0;
  log: { seq: number; id: string; kind: "c" | "u" | "d" }[] = [];
  submissions: FakeSubmission[] = [];
  /** Next submissions answer this set error type instead of sending. */
  failSubmissions: string | null = null;
  /** Next sends go out but their move to Sent fails (the implicit Email/set says notUpdated). */
  failSentMove: string | null = null;
  /** Next creates answer this set error type instead of storing. */
  failCreates: string | null = null;
  /** The next destroy answers this set error type instead of removing. */
  failDestroys: string | null = null;
  /** Next updates answer this set error type instead of changing. */
  failUpdates: string | null = null;
  /** Requests that fail as if offline. */
  offline = false;
  /** The next N requests run on the server, but their answer is lost on the way back. */
  dropAnswers = 0;
  requests = 0;
  /** Not indexed yet: the server shows these only once an `inMailbox` query reaches the end. */
  private unindexed = new Set<string>();
  private order = new Map<string, number>();
  private batch = 500;
  /** `loadOlder` finds the lock busy: nothing more gets indexed. */
  loadOlderFails = false;
  private next = 1;

  /**
   * Like the server: the newest `count` of each folder are indexed first, by insertion order (a
   * stand-in for the UID, not by `receivedAt`); each `loadOlder` indexes the next `count`.
   */
  indexNewest(count: number): void {
    this.batch = count;
    const seen = new Map<string, number>();
    for (const id of this.byInsertion()) {
      for (const folder of Object.keys(this.emails.get(id)?.mailboxIds ?? {})) {
        const n = (seen.get(folder) ?? 0) + 1;
        seen.set(folder, n);
        if (n > count) this.unindexed.add(id);
      }
    }
  }

  private byInsertion(): string[] {
    return [...this.emails.keys()].sort(
      (a, b) => (this.order.get(b) ?? 0) - (this.order.get(a) ?? 0),
    );
  }

  private loadOlder(folder: string): void {
    if (this.loadOlderFails) return;
    let taken = 0;
    for (const id of this.byInsertion()) {
      if (taken >= this.batch) break;
      if (this.unindexed.has(id) && this.emails.get(id)?.mailboxIds[folder]) {
        this.unindexed.delete(id);
        // Like the indexer: a newly indexed message is a created one.
        this.record(id, "c");
        taken += 1;
      }
    }
  }

  add(receivedAt: string, extra: Partial<JmapEmailMeta> = {}): JmapEmailMeta {
    const id = `e${this.next++}`;
    const email: JmapEmailMeta = {
      id,
      blobId: `b-${id}`,
      threadId: `t-${id}`,
      mailboxIds: { inbox: true },
      keywords: {},
      size: 100,
      receivedAt,
      messageId: [`${id}@example.test`],
      inReplyTo: null,
      references: null,
      from: [{ email: "carol@example.test" }],
      to: [{ email: "bob@example.test" }],
      cc: null,
      subject: `Message ${id}`,
      preview: "",
      ...extra,
    };
    this.emails.set(id, email);
    this.order.set(id, this.order.size + 1);
    this.bodies.set(id, `Body of ${id}`);
    this.record(id, "c");
    return email;
  }

  update(id: string, changes: Partial<JmapEmailMeta>): void {
    const email = this.emails.get(id);
    if (!email) return;
    this.emails.set(id, { ...email, ...changes });
    this.record(id, "u");
  }

  remove(id: string): void {
    this.emails.delete(id);
    this.record(id, "d");
  }

  private record(id: string, kind: "c" | "u" | "d"): void {
    this.seq += 1;
    this.log.push({ seq: this.seq, id, kind });
  }

  get state(): string {
    return `s${this.seq}`;
  }

  private sorted(after: string | null, before: string | null, inMailbox: string | null): string[] {
    return [...this.emails.values()]
      .filter(
        (email) =>
          (after === null || email.receivedAt >= after) &&
          (before === null || email.receivedAt < before),
      )
      .filter((email) => !this.unindexed.has(email.id))
      .filter((email) => inMailbox === null || email.mailboxIds[inMailbox])
      .sort((a, b) =>
        a.receivedAt < b.receivedAt ? 1 : a.receivedAt > b.receivedAt ? -1 : a.id < b.id ? 1 : -1,
      )
      .map((email) => email.id);
  }

  readonly call: MailJmapCall = async (calls: JmapInvocation[]) => {
    this.requests += 1;
    if (this.offline) throw new TypeError("Failed to fetch");
    const out = new Map<string, [string, unknown]>();
    const results = new Map<string, unknown>();
    for (const [name, rawArgs, id] of calls) {
      const args = { ...(rawArgs as Record<string, unknown>) };
      const ref = args["#ids"] as { resultOf: string } | undefined;
      if (ref) args.ids = (results.get(ref.resultOf) as { ids: string[] }).ids;
      const answer = this.method(name, args);
      results.set(id, answer[1]);
      out.set(id, answer);
      const sent = (answer[1] as { created?: Record<string, unknown> }).created;
      if (name === "EmailSubmission/set" && sent && this.failSentMove) {
        // As the server answers: the implicit Email/set shares the call id.
        const emailId = this.submissions[this.submissions.length - 1]?.emailId ?? "";
        out.set(`${id}:Email/set`, [
          "Email/set",
          { notUpdated: { [emailId]: { type: this.failSentMove } } },
        ]);
      }
    }
    if (this.dropAnswers > 0) {
      this.dropAnswers -= 1;
      throw new TypeError("Failed to fetch");
    }
    return out;
  };

  private method(name: string, args: Record<string, unknown>): [string, unknown] {
    switch (name) {
      case "Mailbox/get":
        return [name, { list: this.mailboxes }];
      case "Email/query": {
        const filter = (args.filter ?? {}) as {
          after?: string;
          before?: string;
          inMailbox?: string;
        };
        let ids = this.sorted(
          filter.after ?? null,
          filter.before ?? null,
          filter.inMailbox ?? null,
        );
        let start = (args.position as number | undefined) ?? 0;
        if (start < 0) start = Math.max(0, ids.length + start);
        const limit = (args.limit as number | undefined) ?? 500;
        if (
          filter.inMailbox &&
          !args.anchor &&
          (args.position as number) >= 0 &&
          start + limit >= ids.length
        ) {
          // The page reaches the end of the index: the server indexes the folder's older mail.
          this.loadOlder(filter.inMailbox);
          ids = this.sorted(filter.after ?? null, filter.before ?? null, filter.inMailbox);
        }
        if (args.anchor) {
          const index = ids.indexOf(args.anchor as string);
          if (index < 0) return ["error", { type: "anchorNotFound" }];
          start = index + ((args.anchorOffset as number | undefined) ?? 0);
        }
        const total =
          args.calculateTotal === true
            ? filter.inMailbox &&
              !filter.after &&
              !filter.before &&
              [...this.unindexed].some((id) => this.emails.get(id)?.mailboxIds[filter.inMailbox!])
              ? [...this.emails.values()].filter((email) => email.mailboxIds[filter.inMailbox!])
                  .length
              : ids.length
            : undefined;
        return [
          name,
          {
            ids: ids.slice(start, start + limit),
            position: start,
            ...(total === undefined ? {} : { total }),
          },
        ];
      }
      case "Email/get": {
        const ids = (args.ids as string[]) ?? [];
        const wantsBody = (args.properties as string[] | undefined)?.includes("bodyValues");
        const max = args.maxBodyValueBytes as number | undefined;
        const list = ids.flatMap((id): unknown[] => {
          const email = this.emails.get(id);
          if (!email) return [];
          if (!wantsBody) return [email];
          const text = this.bodies.get(id) ?? "";
          const truncated = max !== undefined && text.length > max;
          return [
            {
              id,
              bodyValues: {
                "1": { value: truncated ? text.slice(0, max) : text, isTruncated: truncated },
              },
              textBody: [
                { partId: "1", blobId: null, size: text.length, name: null, type: "text/plain" },
              ],
              htmlBody: [],
              attachments: [],
            },
          ];
        });
        return [
          name,
          { state: this.state, list, notFound: ids.filter((id) => !this.emails.has(id)) },
        ];
      }
      case "Email/changes": {
        const since = Number(String(args.sinceState).slice(1));
        if (since < this.floor) return ["error", { type: "cannotCalculateChanges" }];
        const max = (args.maxChanges as number | undefined) ?? 500;
        const rows = this.log.filter((row) => row.seq > since).slice(0, max);
        const more = this.log.filter((row) => row.seq > since).length > rows.length;
        const kinds = new Map<string, "c" | "u" | "d">();
        for (const row of rows) {
          const before = kinds.get(row.id);
          kinds.set(row.id, before === "c" && row.kind !== "d" ? "c" : row.kind);
        }
        const pick = (kind: string) => [...kinds].filter(([, k]) => k === kind).map(([id]) => id);
        const last = rows[rows.length - 1]?.seq ?? since;
        return [
          name,
          {
            newState: `s${more ? last : this.seq}`,
            hasMoreChanges: more,
            created: pick("c"),
            updated: pick("u"),
            destroyed: pick("d"),
          },
        ];
      }
      case "Email/set": {
        const out: Record<string, unknown> = {};
        const update = (args.update ?? {}) as Record<string, Record<string, unknown>>;
        for (const [id, changes] of Object.entries(update)) {
          const email = this.emails.get(id);
          if (!email || this.failUpdates) {
            const type = email ? this.failUpdates : "notFound";
            out.notUpdated = { ...(out.notUpdated as object), [id]: { type } };
            continue;
          }
          const keywords = { ...email.keywords };
          let mailboxIds = email.mailboxIds;
          const later: Partial<JmapEmailMeta> = {};
          for (const [path, value] of Object.entries(changes)) {
            if (path === "snoozedUntil" || path === "sendAt") later[path] = value as string | null;
            if (path === "mailboxIds") mailboxIds = value as Record<string, boolean>;
            if (path.startsWith("keywords/")) {
              if (value) keywords[path.slice(9)] = true;
              else delete keywords[path.slice(9)];
            }
          }
          this.update(id, { keywords, mailboxIds, ...later });
        }
        for (const id of (args.destroy ?? []) as string[]) {
          if (this.failDestroys) {
            out.notDestroyed = {
              ...(out.notDestroyed as object),
              [id]: { type: this.failDestroys },
            };
            this.failDestroys = null;
          } else if (this.emails.has(id)) this.remove(id);
          else out.notDestroyed = { ...(out.notDestroyed as object), [id]: { type: "notFound" } };
        }
        const create = (args.create ?? {}) as Record<
          string,
          {
            subject?: string;
            mailboxIds: Record<string, boolean>;
            messageId?: string[];
            sendAt?: string;
            keywords?: Record<string, boolean>;
          }
        >;
        for (const [key, value] of Object.entries(create)) {
          if (this.failCreates) {
            out.notCreated = { ...(out.notCreated as object), [key]: { type: this.failCreates } };
            continue;
          }
          // Like the server: a create naming a Message-ID it holds answers that message.
          const same = value.messageId?.[0];
          const known = same
            ? [...this.emails.values()].find((email) => email.messageId?.[0] === same)
            : undefined;
          const made =
            known ??
            this.add(new Date().toISOString(), {
              subject: value.subject ?? null,
              mailboxIds: value.mailboxIds,
              // As asked; a create that names none is a draft (most fixtures).
              keywords: value.keywords ?? { $draft: true },
              messageId: value.messageId ?? null,
              sendAt: value.sendAt ?? null,
            });
          out.created = { ...(out.created as object), [key]: { id: made.id } };
        }
        return [name, out];
      }
      case "EmailSubmission/set": {
        const create = (args.create ?? {}) as Record<string, { emailId: string }>;
        const out: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(create)) {
          let emailId = value.emailId;
          if (emailId.startsWith("#")) emailId = [...this.emails.keys()].pop() ?? "";
          if (!this.emails.has(emailId)) {
            out.notCreated = {
              [key]: { type: "invalidProperties", description: "emailId must name an Email" },
            };
            continue;
          }
          if (this.failSubmissions) {
            out.notCreated = { [key]: { type: this.failSubmissions } };
            continue;
          }
          this.submissions.push({ emailId });
          if (!this.failSentMove) {
            this.update(emailId, { mailboxIds: { sent: true }, keywords: { $seen: true } });
          }
          out.created = { [key]: { id: `sub-${this.submissions.length}` } };
        }
        return [name, out];
      }
      default:
        return ["error", { type: "unknownMethod" }];
    }
  }
}

/** An ISO time `days` before `now`. */
export function daysAgo(days: number, now = Date.now()): string {
  return new Date(now - days * 24 * 60 * 60 * 1000).toISOString();
}
