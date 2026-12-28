import assert from "node:assert/strict";
import { test } from "node:test";
import { jmapCommands, kebab, lint, restCommands, restName } from "./names.mjs";

const list = {
  content: {
    "application/json": {
      schema: { type: "array", items: { type: "object" } },
    },
  },
};
const op = (extra = {}) => ({ "x-wgw-access": "user", ...extra });

/** @param {Record<string, any>} paths */
const doc = (paths) => ({ paths, components: { schemas: {} } });

test("kebab splits camelCase, dots and underscores", () => {
  assert.equal(kebab("pushSubscriptions"), "push-subscriptions");
  assert.equal(kebab("app_passwords.v2"), "app-passwords-v2");
});

test("a collection, its items and an action get the usual verbs", () => {
  const d = doc({
    "/tasks/items": { get: op({ responses: { 200: list } }), post: op() },
    "/tasks/items/{taskId}": { get: op(), patch: op(), delete: op() },
    "/projects/{project}/archive": { post: op() },
    "/settings/profile": { get: op(), put: op() },
  });
  assert.deepEqual(restName("/tasks/items", "get", d), ["tasks", "list"]);
  assert.deepEqual(restName("/tasks/items", "post", d), ["tasks", "create"]);
  assert.deepEqual(restName("/tasks/items/{taskId}", "patch", d), [
    "tasks",
    "update",
  ]);
  assert.deepEqual(restName("/projects/{project}/archive", "post", d), [
    "projects",
    "archive",
  ]);
  assert.deepEqual(restName("/settings/profile", "get", d), [
    "settings",
    "profile",
    "get",
  ]);
  assert.deepEqual(restName("/settings/profile", "put", d), [
    "settings",
    "profile",
    "set",
  ]);
});

test("x-wgw-cli false and guest-only operations are not commands; a name in the spec wins", () => {
  const { commands, skipped } = restCommands(
    doc({
      "/auth/token": { post: op({ "x-wgw-cli": false }) },
      "/share/{token}": { get: op({ "x-wgw-access": "guest" }) },
      "/files/star": { post: op({ "x-wgw-cli": { name: "files star" } }) },
    }),
  );
  assert.deepEqual(
    skipped.map((s) => s.why),
    ["x-wgw-cli: false", "x-wgw-access: guest"],
  );
  assert.deepEqual(commands, [
    { name: "files star", source: "POST /files/star", named: true },
  ]);
});

test("two operations with one name fail the lint", () => {
  const { problems } = lint(
    doc({
      "/files/star": {
        post: op(),
        delete: op({ "x-wgw-cli": { name: "files star" } }),
      },
    }),
    { methods: {} },
  );
  assert.equal(problems.length, 1);
  assert.equal(problems[0].rule, "one-name");
  assert.match(problems[0].detail, /POST \/files\/star, DELETE \/files\/star/);
});

test("a command that is also a group fails the lint", () => {
  const { problems } = lint(
    doc({
      "/notes/items/{noteId}/star": {
        post: op({ "x-wgw-cli": { name: "notes star" } }),
      },
      "/notes/star/all": {
        get: op({ "x-wgw-cli": { name: "notes star all" } }),
      },
    }),
    { methods: {} },
  );
  assert.deepEqual(
    problems.map((p) => [p.rule, p.name]),
    [["not-a-group", "notes star"]],
  );
});

test("JMAP types get commands per verb; hidden types none; a hint names the group", () => {
  const { commands, skipped } = jmapCommands({
    methods: {
      "CalendarEvent/get": "c",
      "CalendarEvent/query": "c",
      "CalendarEvent/set": "c",
      "Note/get": "n",
      "TeamMember/getAvailability": "a",
    },
    cli: {
      CalendarEvent: { name: "calendars events" },
      Note: { hidden: true },
    },
  });
  assert.deepEqual(
    commands.map((c) => c.name),
    [
      "calendars events list",
      "calendars events get",
      "calendars events create",
      "calendars events update",
      "calendars events delete",
      "team-members get-availability",
    ],
  );
  assert.deepEqual(skipped, ["Note/* (hidden by server hint)"]);
});

test("queryChanges is sync plumbing, listed as skipped", () => {
  const { commands, skipped } = jmapCommands({
    methods: { "Note/query": "n", "Note/queryChanges": "n" },
  });
  assert.deepEqual(
    commands.map((c) => c.name),
    ["notes list"],
  );
  assert.deepEqual(skipped, ["Note/queryChanges (sync plumbing)"]);
});

test("a REST command that is a JMAP group is listed as an overlap", () => {
  const { problems, overlaps } = lint(
    doc({
      "/teams/members": {
        post: op({ "x-wgw-cli": { name: "teams members" } }),
      },
    }),
    {
      methods: { "TeamMember/get": "t" },
      cli: { TeamMember: { name: "teams members" } },
    },
  );
  assert.deepEqual(problems, []);
  assert.deepEqual(
    overlaps.map((o) => o.name),
    ["teams members list", "teams members get"],
  );
});

test("two JMAP types under one hint name fail; a JMAP name REST already has is only listed", () => {
  const result = lint(
    doc({ "/teams/members": { get: op({ responses: { 200: list } }) } }),
    {
      methods: { "TeamMember/get": "t", "Principal/get": "p" },
      cli: {
        TeamMember: { name: "teams members" },
        Principal: { name: "teams members" },
      },
    },
  );
  assert.deepEqual(
    result.problems.map((p) => p.rule),
    ["one-name", "one-name"],
  );
  assert.deepEqual(
    result.overlaps.map((o) => o.name),
    ["teams members list", "teams members list"],
  );
});
