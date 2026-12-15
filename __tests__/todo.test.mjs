import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { createActor } from "xstate";
import {
  formatTodosCommandOutput,
  renderAgentUpdateEntry,
  renderRespondCall,
  renderRespondResult,
  renderTodoCall,
  renderTodoResult,
} from "../extensions/todo/components/agent-update.ts";
import { truncateLine, visibleLength } from "../extensions/todo/components/primitives.ts";
import { createTodoModalActor, todoModalMachine } from "../extensions/todo/machine/modal.machine.ts";
import {
  resolveTaskLifecycle,
  taskLifecycleMachine,
  visualStateFromLifecycleSnapshot,
} from "../extensions/todo/machine/task-lifecycle.machine.ts";
import {
  createTodoAppActor,
  selectOverlayCollapsed,
  selectStepsCollapsed,
  todoAppMachine,
} from "../extensions/todo/machine/todo-app.machine.ts";
import { TodoModalApp, TodoModalComponent } from "../extensions/todo/pages/modal-app.ts";
import {
  DEFAULT_COLLAPSE_STEPS_KEY,
  renderOverlayPage,
  selectOverlayTreeLayout,
  TodoOverlay,
  WIDGET_KEY,
} from "../extensions/todo/pages/overlay.page.ts";
import { renderTaskDetailPage } from "../extensions/todo/pages/task-detail.page.ts";
import { renderTaskListPage } from "../extensions/todo/pages/task-list.page.ts";
import { AGENT_UPDATE_ENTRY_TYPE, clearTodoBridgeForTest, RESPOND_TOOL_NAME } from "../extensions/todo/state/bridge.ts";
import {
  applyTaskMutation,
  buildSteerMessage,
  buildTaskForest,
  deriveBlocks,
  detectCycle,
  emptyTaskState,
  formatBlockerTag,
  formatTaskForEditor,
  formatTaskUrlLabel,
  getTaskVisualState,
  hasAncestorCycle,
  hasCollapsibleSteps,
  isStepTask,
  isTaskBlocked,
  parseGitHubRepoWebUrl,
  parseTaskFromEditor,
  replayFromBranch,
  resolveTaskPrUrl,
  sanitizeTerminalText,
  STATE_ENTRY_TYPE,
  supportsTerminalHyperlinks,
  TOOL_NAME,
  validateCodeExample,
} from "../extensions/todo/state/task-store.ts";
import orchestrateTodo, {
  COMMAND_NAME,
  parseTodosCommandArg,
  prepareTodoArguments,
  RespondParamsSchema,
  TodoParamsSchema,
} from "../extensions/todo.ts";

const ROOT = resolve(import.meta.dirname, "..");

const plainTheme = {
  fg: (_color, text) => text,
  bold: (text) => text,
  strikethrough: (text) => `~${text}~`,
};

const taggedTheme = {
  fg: (color, text) => `<${color}>${text}</${color}>`,
  bold: (text) => `<b>${text}</b>`,
  strikethrough: (text) => `~${text}~`,
};

function run(state, params) {
  return applyTaskMutation(state, params.action, params);
}

describe("hierarchical todo state and dependency graph", () => {
  test("creates nested 3-level subtask trees inline and batch subtasks under an existing parent", () => {
    const first = run(emptyTaskState(), {
      action: "create",
      subject: "#42 CSV export",
      kind: "Ticket",
      subtasks: [
        {
          subject: "L1 of 2: Core exporter",
          kind: "layer",
          subtasks: [
            { subject: "review-types", kind: "review", owner: "reviewer" },
            { subject: "review-security", kind: "review", owner: "reviewer" },
          ],
        },
        { subject: "L2 of 2: UI button", kind: "layer" },
      ],
    });
    assert.equal(first.changed, true);
    assert.equal(first.state.tasks.length, 5);
    assert.equal(first.state.tasks[0].kind, "ticket");
    assert.equal(first.state.tasks[1].parentId, 1);
    assert.equal(first.state.tasks[2].parentId, 2);
    assert.equal(first.state.tasks[3].parentId, 2);
    assert.equal(first.state.tasks[4].parentId, 1);

    const batchUnderParent = run(first.state, {
      action: "create",
      parentId: 5,
      tasks: [
        { subject: "Build & self-check", kind: "step" },
        { subject: "Merge PR", kind: "step" },
      ],
    });
    assert.equal(batchUnderParent.changed, true);
    assert.equal(batchUnderParent.state.tasks.length, 7);
    assert.equal(batchUnderParent.state.tasks[5].parentId, 5);
    assert.equal(batchUnderParent.state.tasks[6].parentId, 5);

    const invalidBatch = run(batchUnderParent.state, {
      action: "create",
      subject: "conflict",
      tasks: [{ subject: "item" }],
    });
    assert.equal(invalidBatch.changed, false);
    assert.match(invalidBatch.error, /not both/);
  });

  test("activating a nested subtask promotes pending ancestors and allows concurrent parallel subtasks", () => {
    let state = run(emptyTaskState(), {
      action: "create",
      subject: "#42 CSV export",
      kind: "ticket",
      subtasks: [
        {
          subject: "L1: Core",
          kind: "layer",
          subtasks: [
            { subject: "review-types", kind: "review" },
            { subject: "review-security", kind: "review" },
          ],
        },
      ],
    }).state;

    const r1 = run(state, {
      action: "update",
      id: 3,
      status: "in_progress",
      activeForm: "Running type review",
    });
    assert.equal(r1.changed, true);
    assert.match(r1.text, /activated parent #2, #1/);
    state = r1.state;
    assert.equal(state.tasks.find((t) => t.id === 1).status, "in_progress");
    assert.equal(state.tasks.find((t) => t.id === 2).status, "in_progress");
    assert.equal(state.tasks.find((t) => t.id === 3).status, "in_progress");

    const r2 = run(state, {
      action: "update",
      id: 4,
      status: "in_progress",
      activeForm: "Running security review",
    });
    assert.equal(r2.changed, true);
    state = r2.state;
    // Both parallel reviewers are active simultaneously under L1.
    assert.equal(state.tasks.find((t) => t.id === 3).status, "in_progress");
    assert.equal(state.tasks.find((t) => t.id === 4).status, "in_progress");

    // completeChildren marks the entire subtree completed in one update.
    const done = run(state, { action: "update", id: 1, status: "completed", completeChildren: true });
    assert.equal(done.changed, true);
    assert.match(done.text, /completed 3 subtask/);
    assert.ok(done.state.tasks.every((t) => t.status === "completed"));

    // Completed tasks can be reopened if a regression surfaces.
    const reopened = run(done.state, { action: "update", id: 3, status: "in_progress" });
    assert.equal(reopened.changed, true);
    assert.equal(reopened.state.tasks.find((t) => t.id === 3).status, "in_progress");
  });

  test("enforces parent cycle checks, dependency cycles, cascading subtree delete, and filtered list/get", () => {
    let state = run(emptyTaskState(), {
      action: "create",
      subject: "Parent",
      kind: "ticket",
      subtasks: [
        {
          subject: "Child",
          kind: "layer",
          subtasks: [{ subject: "Grandchild", kind: "review" }],
        },
      ],
    }).state;
    state = run(state, { action: "create", subject: "Follow-up", kind: "ticket", blockedBy: [1] }).state;

    // Ancestor cycle rejection.
    assert.equal(hasAncestorCycle(state.tasks, 1, 3), true);
    const badReparent = run(state, { action: "update", id: 1, parentId: 3 });
    assert.equal(badReparent.changed, false);
    assert.match(badReparent.error, /parent cycle/);

    // Dependency cycle rejection & deriveBlocks.
    assert.deepEqual(deriveBlocks(state.tasks, 1), [4]);
    assert.equal(detectCycle(state.tasks, 1, [4]), true);
    const badDep = run(state, { action: "update", id: 1, addBlockedBy: [4] });
    assert.equal(badDep.changed, false);
    assert.match(badDep.error, /cycle/);

    // Filtering by parentId + kind promotes matching grandchild cleanly instead of dropping it.
    const filtered = run(state, { action: "list", parentId: 1, kind: "review" });
    assert.match(filtered.text, /#3 Grandchild \[review\]/);

    // get displays parent, subtasks, and blocks.
    const got = run(state, { action: "get", id: 1 });
    assert.match(got.text, /blocks: #4/);
    assert.match(got.text, /subtasks \(0\/1\):/);

    // Reparenting to null promotes back to root.
    const promoted = run(state, { action: "update", id: 3, parentId: null });
    assert.equal(promoted.state.tasks.find((t) => t.id === 3).parentId, undefined);

    // Deleting a parent cascades to remaining descendants, and deleted is terminal.
    const deleted = run(state, { action: "delete", id: 1 });
    assert.equal(deleted.changed, true);
    assert.match(deleted.text, /\+ 2 subtask/);
    assert.equal(deleted.state.tasks.find((t) => t.id === 1).status, "deleted");
    assert.equal(deleted.state.tasks.find((t) => t.id === 2).status, "deleted");
    assert.equal(deleted.state.tasks.find((t) => t.id === 3).status, "deleted");
    assert.equal(deleted.state.tasks.find((t) => t.id === 4).status, "pending");

    const resurrect = run(deleted.state, { action: "update", id: 1, status: "pending" });
    assert.equal(resurrect.changed, false);
    assert.match(resurrect.error, /illegal transition/);

    const cleared = run(deleted.state, { action: "clear" });
    assert.equal(cleared.changed, true);
    assert.deepEqual(cleared.state, emptyTaskState());
  });

  test("replays outputty-todo-state, legacy rpiv-todo-state, and toolResult fallback from session branch", () => {
    const legacy = replayFromBranch({
      sessionManager: {
        getBranch: () => [
          {
            type: "custom",
            customType: "rpiv-todo-state",
            data: {
              action: "create",
              params: {},
              tasks: [{ id: 1, subject: "Legacy task", status: "in_progress" }],
              nextId: 2,
            },
          },
        ],
      },
    });
    assert.equal(legacy.tasks.length, 1);
    assert.equal(legacy.tasks[0].subject, "Legacy task");

    const preferred = replayFromBranch({
      sessionManager: {
        getBranch: () => [
          {
            type: "message",
            message: {
              role: "toolResult",
              toolName: TOOL_NAME,
              details: {
                action: "create",
                params: {},
                tasks: [{ id: 1, subject: "From toolResult", status: "pending" }],
                nextId: 2,
              },
            },
          },
          {
            type: "custom",
            customType: STATE_ENTRY_TYPE,
            data: {
              action: "update",
              params: { id: 1, status: "completed" },
              tasks: [{ id: 1, subject: "From custom entry", status: "completed", kind: "ticket" }],
              nextId: 2,
            },
          },
        ],
      },
    });
    assert.equal(preferred.tasks[0].subject, "From custom entry");
    assert.equal(preferred.tasks[0].kind, "ticket");
    assert.equal(sanitizeTerminalText("\x1b[31mhi\x1b[0m\nworld"), "hi world");
  });
});

describe("hierarchical todo overlay and renderers", () => {
  test("renders subtask tree, collapses finished parents, truncates overflow with connected rail, and toggles collapse", () => {
    const created = run(emptyTaskState(), {
      action: "create",
      tasks: [
        {
          subject: "#10 Done ticket",
          kind: "ticket",
          subtasks: [{ subject: "L1", kind: "layer" }],
        },
        {
          subject: "#11 Active ticket",
          kind: "ticket",
          subtasks: [
            {
              subject: "L1: Parser",
              kind: "layer",
              subtasks: [
                { subject: "review-types", kind: "review" },
                { subject: "review-security", kind: "review" },
              ],
            },
            { subject: "L2: CLI", kind: "layer" },
          ],
        },
      ],
    });
    assert.equal(created.changed, true);
    let state = run(created.state, {
      action: "create",
      subject: "#12 Queued ticket",
      kind: "ticket",
      blockedBy: [3],
    }).state;
    state = run(state, { action: "update", id: 1, status: "completed", completeChildren: true }).state;
    state = run(state, { action: "update", id: 5, status: "in_progress", activeForm: "Auditing types" }).state;

    // Forest with collapseCompletedParents hides #2 under completed #1, but expands active #3.
    const collapsedForest = buildTaskForest(state.tasks, { collapseCompletedParents: true });
    assert.ok(!collapsedForest.some((node) => node.task.id === 2));
    assert.ok(collapsedForest.some((node) => node.task.id === 5));

    const overlay = new TodoOverlay(() => state);
    const lines = overlay.renderWidget(plainTheme, 120);
    assert.match(lines[0], /Todos \(2\/8\)/);
    assert.match(lines[1], /├─ ✓ #1 ~#10 Done ticket~ \[ticket\] \(1\/1\)/);
    assert.match(lines[2], /├─ ◐ #3 #11 Active ticket \[ticket\] \(0\/4\)/);
    assert.match(lines[3], /│ {2}├─ ◐ #4 L1: Parser \[layer\] \(0\/2\)/);
    assert.match(lines[4], /│ {2}│ {2}├─ ◐ #5 review-types \[review\] \(Auditing types\)/);
    assert.match(lines[7], /└─ ○ #8 #12 Queued ticket \[ticket\] ⛓ #3/);

    // Overflow keeps active branch and connects root rail into "└─ +N more (...)".
    const prevMax = process.env.OUTPUTTY_TODO_MAX_LINES;
    process.env.OUTPUTTY_TODO_MAX_LINES = "5";
    try {
      const truncated = overlay.renderWidget(plainTheme, 120);
      assert.equal(truncated.length, 6); // heading + 3 body + overflow + trailing blank
      assert.match(truncated[4], /^└─ \+\d+ more \(/);
      // Active branch root connects cleanly down to overflow.
      assert.match(truncated[1], /^├─ ◐ #3/);
      assert.match(truncated[2], /^│ {2}├─ ◐ #4/);
    } finally {
      if (prevMax === undefined) delete process.env.OUTPUTTY_TODO_MAX_LINES;
      else process.env.OUTPUTTY_TODO_MAX_LINES = prevMax;
    }

    // Heading click toggles collapsed view.
    let registeredFactory;
    const mockUI = {
      theme: plainTheme,
      setWidget: (key, factory) => {
        if (key === WIDGET_KEY) registeredFactory = factory;
      },
    };
    overlay.setUICtx(mockUI);
    overlay.update();
    assert.equal(overlay.isRegistered(), true);
    let renderRequested = false;
    const widget = registeredFactory({ requestRender: () => (renderRequested = true) }, plainTheme);
    assert.equal(widget.handleMouse({ type: "click", button: "left", y: 2 }), undefined);
    assert.deepEqual(widget.handleMouse({ type: "click", button: "left", y: 0 }), { handled: true });
    assert.equal(renderRequested, true);
    const collapsedLines = widget.render(80);
    assert.match(collapsedLines[1], /└─ .*to expand|collapsed/);

    // /todos command and tool renderers format cleanly.
    const cmdOut = formatTodosCommandOutput(state);
    assert.match(cmdOut, /^Todos \(2\/8 done/);
    assert.match(cmdOut, /#2 L1 \[layer\]/);
    const callText = renderTodoCall(
      { action: "create", subject: "#42", subtasks: [{ subject: "L1" }] },
      plainTheme,
      state,
    );
    assert.match(callText.render(80).join(""), /#42 \(\+1 subtasks\)/);
    const errText = renderTodoResult({ details: { error: "boom" } }, plainTheme, true);
    assert.match(errText.render(80).join(""), /✗ boom/);
  });
});

describe("todo extension lifecycle and real Pi RPC loading", () => {
  test("isolates state per session, decodes stringified arrays, and persists mutations via appendEntry", async () => {
    const tools = new Map();
    const handlers = new Map();
    const appended = [];
    const pi = {
      registerTool: (def) => tools.set(def.name, def),
      registerCommand: () => {},
      registerShortcut: () => {},
      appendEntry: (type, data) => appended.push({ type, data }),
      on: (event, fn) => handlers.set(event, fn),
    };
    orchestrateTodo(pi);

    const tool = tools.get(TOOL_NAME);
    assert.ok(tool);
    assert.deepEqual(prepareTodoArguments({ action: "create", subtasks: '[{"subject":"L1"}]' }), {
      action: "create",
      subtasks: [{ subject: "L1" }],
    });

    const ctxA = { hasUI: false, sessionManager: { getSessionId: () => "sess-A", getBranch: () => [] } };
    const ctxB = { hasUI: false, sessionManager: { getSessionId: () => "sess-B", getBranch: () => [] } };

    await tool.execute("1", { action: "create", subject: "Task A", kind: "ticket" }, undefined, undefined, ctxA);
    assert.equal(appended.length, 1);
    assert.equal(appended[0].type, STATE_ENTRY_TYPE);

    const listB = await tool.execute("2", { action: "list" }, undefined, undefined, ctxB);
    assert.equal(listB.content[0].text, "No tasks");
    assert.equal(appended.length, 1, "read-only list does not append a session entry");

    const listA = await tool.execute("3", { action: "list" }, undefined, undefined, ctxA);
    assert.match(listA.content[0].text, /#1 Task A \[ticket\]/);
  });

  test("real pi loads extensions/todo.ts cleanly and registers /todos", () => {
    const result = spawnSync(
      "pi",
      ["--mode", "rpc", "--no-session", "--no-extensions", "-e", join(ROOT, "extensions/todo.ts")],
      {
        input: JSON.stringify({ type: "get_commands" }) + "\n",
        encoding: "utf8",
        timeout: 20_000,
      },
    );
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const response = result.stdout
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line))
      .find((entry) => entry.type === "response" && entry.command === "get_commands");
    assert.ok(response?.success, "get_commands succeeded");
    const commands = response.data.commands.map((command) => command.name);
    assert.ok(commands.includes(COMMAND_NAME), `expected /${COMMAND_NAME} in [${commands.join(", ")}]`);
  });

  test("tracks just-in-time plans, concise outcome summaries, production diffs, and blocks test/doc codeExamples", () => {
    let state = run(emptyTaskState(), {
      action: "create",
      tasks: [
        { subject: "#2399 Auth tokens", kind: "ticket" },
        { subject: "#2405 Rate limiter", kind: "ticket" },
      ],
    }).state;

    // Starting without plan emits a gentle reminder.
    const startedNoPlan = run(state, { action: "update", id: 1, status: "in_progress" });
    assert.match(startedNoPlan.text, /set plan on what will be done/);

    // Populating plan on start + adding small subtasks under the stage.
    state = run(startedNoPlan.state, {
      action: "update",
      id: 1,
      plan: "Add expires_at column and reject expired tokens before DB lookup.",
    }).state;
    state = run(state, {
      action: "create",
      parentId: 1,
      tasks: [
        { subject: "Enforce token expiry in verifyToken", kind: "step" },
        { subject: "Add legacy fallback shim", kind: "step" },
      ],
    }).state;

    // Rejects test-only and doc-only codeExamples.
    assert.ok(validateCodeExample("// __tests__/auth.test.ts:14\n- expect(a).toBe(1)\n+ expect(a).toBe(2)"));
    assert.ok(validateCodeExample("// README.md:20\n- old doc\n+ new doc"));
    assert.equal(
      validateCodeExample(
        "// src/auth/verify.ts:42\n- if (!row) return null;\n+ if (!row || row.expiresAt <= now) return null;",
      ),
      null,
    );

    const rejectedTestExample = run(state, {
      action: "update",
      id: 3,
      status: "completed",
      summary: "Verified expiry guard.",
      codeExample: "// __tests__/verify.test.ts:10\n- ok(true)\n+ ok(false)",
    });
    assert.equal(rejectedTestExample.changed, false);
    assert.match(rejectedTestExample.error, /production code, not test or documentation/);

    // Valid production before/after codeExample succeeds and shows in get + overlay + /todos.
    const doneSubtask = run(state, {
      action: "update",
      id: 3,
      status: "completed",
      summary:
        "Expired sessions could still pass signature validation until rotation ran. Added a monotonic expiry check in verifyToken before loading the user record so expired tokens fail fast.",
      codeExample:
        "// src/auth/verify.ts:42\n- const session = await store.load(claims.sid);\n+ if (claims.exp <= clock.now()) return null;\n+ const session = await store.load(claims.sid);",
    });
    assert.equal(doneSubtask.changed, true);
    assert.doesNotMatch(doneSubtask.text, /note: add a concise/);
    state = doneSubtask.state;

    // Finished subtask dynamically reshapes subsequent todos (deletes unneeded #4, updates pending #2).
    state = run(state, { action: "delete", id: 4 }).state;
    state = run(state, {
      action: "update",
      id: 2,
      plan: "Reuse verifyToken clock helper for sliding-window timestamps.",
    }).state;

    const got = run(state, { action: "get", id: 3 });
    assert.match(got.text, /summary:\nExpired sessions/);
    assert.match(got.text, /codeExample:\n\/\/ src\/auth\/verify\.ts:42/);

    const inspected = [];
    const overlay = new TodoOverlay(
      () => state,
      (taskId) => inspected.push(taskId),
    );
    let factory;
    overlay.setUICtx({
      theme: plainTheme,
      setWidget: (key, fn) => {
        if (key === WIDGET_KEY) factory = fn;
      },
    });
    overlay.update();
    const widget = factory({ requestRender: () => {} }, plainTheme);
    const lines = widget.render(140);
    assert.match(lines[0], /click item to inspect/);
    assert.match(lines[2], /#3 ~Enforce token expiry in verifyToken~ \[step\] ± · Expired sessions/);

    // Clicking row 2 inspects task #3; clicking row 3 inspects pending task #2.
    assert.deepEqual(widget.handleMouse({ type: "click", button: "left", y: 2 }), { handled: true });
    assert.deepEqual(widget.handleMouse({ type: "click", button: "left", y: 3 }), { handled: true });
    assert.deepEqual(inspected, [3, 2]);

    // Replay preserves plan, summary, codeExample, and steeredByUser.
    const replayed = replayFromBranch({
      sessionManager: {
        getBranch: () => [
          {
            type: "custom",
            customType: STATE_ENTRY_TYPE,
            data: { action: "update", params: {}, tasks: state.tasks, nextId: state.nextId },
          },
        ],
      },
    });
    assert.equal(replayed.tasks.find((t) => t.id === 3).codeExample, state.tasks.find((t) => t.id === 3).codeExample);
    assert.equal(replayed.tasks.find((t) => t.id === 2).plan, state.tasks.find((t) => t.id === 2).plan);
  });

  test("TodoModalComponent displays outcome diffs, navigates subtasks, and emits edit/delete actions", () => {
    let state = run(emptyTaskState(), {
      action: "create",
      subject: "#2399 Auth tokens",
      kind: "ticket",
      plan: "Ship strict token expiry enforcement.",
      subtasks: [{ subject: "Guard verifyToken", kind: "step" }],
    }).state;
    state = run(state, {
      action: "update",
      id: 2,
      status: "completed",
      summary: "Rejected expired tokens before DB load to prevent stale sessions from authenticating.",
      codeExample:
        "// src/auth.ts:18\n- return loadUser(claims.sub);\n+ if (claims.exp <= now()) return null;\n+ return loadUser(claims.sub);",
    }).state;

    const results = [];
    const modal = new TodoModalComponent({
      getState: () => state,
      tui: { requestRender: () => {}, terminal: { rows: 34 } },
      theme: plainTheme,
      initialTaskId: 1,
      done: (res) => results.push(res),
    });

    const parentLines = modal.render(90);
    const parentText = parentLines.join("\n");
    assert.match(parentText, /#1 #2399 Auth tokens/);
    assert.match(parentText, /Plan/);
    assert.match(parentText, /Ship strict token expiry enforcement\./);
    assert.match(parentText, /Steps \(1\/1\)/);
    assert.match(parentText, /#2 ~Guard verifyToken~ \[step\] ± · Rejected expired tokens/);

    // Click the child step row inside the modal to drill into its outcome + diff.
    const childRowIndex = parentLines.findIndex((line) => line.includes("Guard verifyToken"));
    assert.ok(childRowIndex > 0);
    modal.handleMouse({ type: "click", button: "left", x: 6, y: childRowIndex });
    const childText = modal.render(90).join("\n");
    assert.match(childText, /#2 Guard verifyToken/);
    assert.match(childText, /Outcome/);
    assert.match(childText, /Code Change/);
    assert.match(childText, /\+ if \(claims\.exp <= now\(\)\) return null;/);

    // Backspace returns to parent, 'e' requests edit, 'Esc' closes.
    modal.handleInput("\x7f");
    assert.match(modal.render(90).join("\n"), /#1 #2399 Auth tokens/);
    modal.handleInput("e");
    assert.deepEqual(results, [{ action: "edit", taskId: 1 }]);
  });

  test("clicking a pending todo item opens the modal, saves edited plan, and steers the agent", async () => {
    const tools = new Map();
    const commands = new Map();
    const appended = [];
    const userMessages = [];
    const notifications = [];
    let widgetFactory;
    let isIdle = false;

    const pi = {
      registerTool: (def) => tools.set(def.name, def),
      registerCommand: (name, def) => commands.set(name, def),
      registerShortcut: () => {},
      appendEntry: (type, data) => appended.push({ type, data }),
      sendUserMessage: async (content, opts) => userMessages.push({ content, opts }),
      on: () => {},
    };
    orchestrateTodo(pi);

    const ctx = {
      mode: "tui",
      hasUI: true,
      isIdle: () => isIdle,
      sessionManager: { getSessionId: () => "sess-steer", getBranch: () => [] },
      ui: {
        theme: plainTheme,
        setWidget: (key, fn) => {
          if (key === WIDGET_KEY) widgetFactory = fn;
        },
        notify: (msg, type) => notifications.push({ msg, type }),
        custom: async (factory) => {
          let resolved;
          const comp = await factory(
            { requestRender: () => {}, terminal: { rows: 32 } },
            plainTheme,
            undefined,
            (res) => {
              resolved = res;
            },
          );
          comp.render(90);
          comp.handleInput("e");
          return resolved;
        },
        editor: async (_title, prefill) => {
          assert.match(prefill, /Subject: #2405 Rate limiter/);
          return [
            "# Editing todo #2",
            "Subject: #2405 Per-key rate limiter",
            "",
            "Plan:",
            "Use token bucket keyed by API key instead of IP.",
          ].join("\n");
        },
        confirm: async () => true,
      },
    };

    const tool = tools.get(TOOL_NAME);
    await tool.execute(
      "c1",
      {
        action: "create",
        tasks: [
          { subject: "#2399 Auth tokens", kind: "ticket" },
          { subject: "#2405 Rate limiter", kind: "ticket" },
        ],
      },
      undefined,
      undefined,
      ctx,
    );

    // Mount widget and click row 2 (#2 Rate limiter) while agent is streaming (isIdle = false).
    const widget = widgetFactory({ requestRender: () => {} }, plainTheme);
    widget.render(100);
    widget.handleMouse({ type: "click", button: "left", y: 2 });
    await new Promise((resolveTick) => setTimeout(resolveTick, 10));

    // Verify task updated with steeredByUser, persisted, and steering message delivered with deliverAs: "steer".
    const got = await tool.execute("g1", { action: "get", id: 2 }, undefined, undefined, ctx);
    assert.match(got.content[0].text, /#2 #2405 Per-key rate limiter/);
    assert.match(got.content[0].text, /steeredByUser: true/);
    assert.match(got.content[0].text, /Use token bucket keyed by API key/);
    assert.equal(userMessages.length, 1);
    assert.deepEqual(userMessages[0].opts, { deliverAs: "steer" });
    assert.match(userMessages[0].content, /I updated pending todo #2/);
    assert.match(userMessages[0].content, /Use token bucket keyed by API key/);

    // /todos #2 when idle sends without deliverAs: "steer".
    isIdle = true;
    assert.equal(parseTodosCommandArg("#2"), 2);
    assert.equal(parseTodosCommandArg("bad"), undefined);
    const parsedFreeform = parseTaskFromEditor("Just use fixed windows.", {
      id: 2,
      subject: "Rate limiter",
      status: "pending",
    });
    assert.equal(parsedFreeform.subject, "Rate limiter");
    assert.equal(parsedFreeform.plan, "Just use fixed windows.");
    const steerDelete = buildSteerMessage(
      { id: 2, subject: "Rate limiter", status: "pending" },
      { id: 2, subject: "Rate limiter", status: "pending" },
      true,
    );
    assert.match(steerDelete, /removed pending todo #2/);
    assert.ok(formatTaskForEditor({ id: 2, subject: "Rate limiter", status: "pending" }).includes("Plan:"));
  });

  test("agents and subagents send live respond updates and reviewers add todo items directly onto the parent tree", async () => {
    clearTodoBridgeForTest();
    try {
      const parentTools = new Map();
      const parentHandlers = new Map();
      const parentEntries = [];
      const parentRenderers = new Map();
      let parentWidgetFactory;
      let parentRenderCount = 0;

      const parentPi = {
        registerTool: (def) => parentTools.set(def.name, def),
        registerCommand: () => {},
        registerShortcut: () => {},
        registerEntryRenderer: (type, renderer) => parentRenderers.set(type, renderer),
        appendEntry: (type, data) => parentEntries.push({ type, data }),
        on: (event, fn) => parentHandlers.set(event, fn),
      };
      orchestrateTodo(parentPi);

      const childTools = new Map();
      const childEntries = [];
      const childPi = {
        registerTool: (def) => childTools.set(def.name, def),
        registerCommand: () => {},
        registerShortcut: () => {},
        registerEntryRenderer: () => {},
        appendEntry: (type, data) => childEntries.push({ type, data }),
        on: () => {},
      };
      orchestrateTodo(childPi);

      const parentSessionFile = "/tmp/outputty-parent-session.jsonl";
      const parentCtx = {
        mode: "tui",
        hasUI: true,
        sessionManager: {
          getSessionId: () => "parent-sess",
          getSessionFile: () => parentSessionFile,
          getSessionName: () => "builder-1",
          getBranch: () => [],
        },
        ui: {
          theme: plainTheme,
          setWidget: (key, fn) => {
            if (key === WIDGET_KEY) parentWidgetFactory = fn;
          },
          notify: () => {},
        },
      };

      const reviewerCtx = {
        mode: "print",
        hasUI: false,
        sessionManager: {
          getSessionId: () => "reviewer-sess",
          getSessionFile: () => "/tmp/outputty-reviewer-session.jsonl",
          getSessionName: () => "reviewer#rev1a2b",
          getHeader: () => ({ parentSession: parentSessionFile }),
          getBranch: () => [],
        },
      };

      await parentHandlers.get("session_start")({}, parentCtx);

      // Parent creates high-level ticket stage and marks it in_progress.
      const parentTodo = parentTools.get(TOOL_NAME);
      const parentRespond = parentTools.get(RESPOND_TOOL_NAME);
      await parentTodo.execute(
        "p1",
        {
          action: "create",
          subject: "#2399 Auth token expiry",
          kind: "ticket",
          plan: "Enforce strict JWT expiry and review edge cases.",
        },
        undefined,
        undefined,
        parentCtx,
      );
      await parentTodo.execute(
        "p2",
        { action: "update", id: 1, status: "in_progress" },
        undefined,
        undefined,
        parentCtx,
      );

      const widget = parentWidgetFactory({ requestRender: () => (parentRenderCount += 1) }, plainTheme);
      const beforeOverlay = widget.render(100).join("\n");
      assert.match(beforeOverlay, /◐ #2399 Auth token expiry \[ticket\]/);
      assert.doesNotMatch(beforeOverlay, /Reject missing or expired exp claim/);

      // Reviewer subagent sends a live mid-work update via `respond` and adds a `fix` todo item directly to parent.
      const childTodo = childTools.get(TOOL_NAME);
      const childRespond = childTools.get(RESPOND_TOOL_NAME);

      const childRespondRes = await childRespond.execute(
        "r1",
        { message: "Spotted missing exp <= now check in src/auth.ts:18 — filing fix item.", taskId: 1 },
        undefined,
        undefined,
        reviewerCtx,
      );
      assert.match(childRespondRes.content[0].text, /Delivered live update to user as reviewer#rev1a2b/);

      const childCreateRes = await childTodo.execute(
        "r2",
        {
          action: "create",
          parentId: 1,
          subject: "Reject missing or expired exp claim in verifyToken",
          kind: "fix",
          plan: "Guard !claims.exp || claims.exp <= now() in src/auth.ts:18 before DB lookup.",
        },
        undefined,
        undefined,
        reviewerCtx,
      );
      assert.match(childCreateRes.content[0].text, /Created #2:/);

      // Parent also sends a live update mid-work without ending its turn.
      await parentRespond.execute(
        "p3",
        { message: "Applying reviewer fix #2 now.", taskId: 2 },
        undefined,
        undefined,
        parentCtx,
      );

      // Child session itself received zero local entries — everything bridged cleanly into the parent session.
      assert.equal(childEntries.length, 0);
      assert.ok(parentRenderCount >= 1);

      const parentState = await parentTodo.execute("p4", { action: "get", id: 2 }, undefined, undefined, parentCtx);
      assert.match(parentState.content[0].text, /#2 Reject missing or expired exp claim in verifyToken/);
      assert.match(parentState.content[0].text, /owner: reviewer#rev1a2b/);

      const overlayLines = widget.render(120).join("\n");
      assert.match(overlayLines, /#2 Reject missing or expired exp claim in verifyToken \[fix\]/);

      // Modal shows `by reviewer#rev1a2b` for the reviewer-created todo item.
      const latestSnapshot = parentEntries.filter((entry) => entry.type === STATE_ENTRY_TYPE).at(-1).data;
      const modal = new TodoModalComponent({
        getState: () => ({ tasks: latestSnapshot.tasks, nextId: latestSnapshot.nextId }),
        tui: { requestRender: () => {}, terminal: { rows: 30 } },
        theme: plainTheme,
        initialTaskId: 2,
        done: () => {},
      });
      assert.match(modal.render(90).join("\n"), /by reviewer#rev1a2b/);

      // Both live updates landed as AGENT_UPDATE_ENTRY_TYPE entries on parent and render via the registered renderer.
      const updates = parentEntries.filter((entry) => entry.type === AGENT_UPDATE_ENTRY_TYPE);
      assert.equal(updates.length, 2);
      assert.equal(updates[0].data.sender, "reviewer#rev1a2b");
      assert.equal(updates[0].data.taskId, 1);
      assert.equal(updates[1].data.sender, "builder-1");
      assert.equal(updates[1].data.taskId, 2);

      const entryRenderer = parentRenderers.get(AGENT_UPDATE_ENTRY_TYPE);
      assert.equal(typeof entryRenderer, "function");
      const compactCard = entryRenderer({ data: updates[0].data }, { expanded: false }, plainTheme)
        .render(80)
        .join("\n");
      assert.match(compactCard, /◆ reviewer#rev1a2b \(#1\)/);
      assert.match(compactCard, /│ Spotted missing exp <= now check/);

      const expandedCard = renderAgentUpdateEntry({ data: updates[1].data }, { expanded: true }, plainTheme)
        .render(80)
        .join("\n");
      assert.match(expandedCard, /◆ builder-1 \(#2\)/);
      assert.match(expandedCard, /│ Applying reviewer fix #2 now\./);

      assert.match(
        renderRespondCall({ label: "reviewer", taskId: 2, message: "Checking auth" }, plainTheme).render(80)[0],
        /respond reviewer \(#2\) Checking auth/,
      );
      assert.match(renderRespondResult(childRespondRes, plainTheme, false).render(80)[0], /✓ sent/);

      // Empty message returns an explicit error without emitting an update.
      const emptyRes = await parentRespond.execute("p5", { message: "   " }, undefined, undefined, parentCtx);
      assert.match(emptyRes.content[0].text, /Error: message required/);
      assert.match(renderRespondResult(emptyRes, plainTheme, false).render(80)[0], /✗ Error: message required/);

      // Shutdown unregisters the bridge cleanly.
      await parentHandlers.get("session_shutdown")({}, parentCtx);
    } finally {
      clearTodoBridgeForTest();
    }
  });
});

describe("todo overlay keeps active subtasks grouped and renders clickable PR URLs instead of [layer]", () => {
  test("keeps active ticket layers and completed subtasks under their parent instead of dumping them into root overflow", () => {
    let state = run(emptyTaskState(), {
      action: "create",
      tasks: [
        {
          subject: "#2399 Kernel cleanup, typed meta, and schema contract",
          kind: "ticket",
          subtasks: [
            {
              subject: "L1 of 5: Split src/kernel/engine.ts (PR #2410)",
              kind: "layer",
              url: "https://github.com/outputty/laygo/pull/2410",
            },
            {
              subject: "L2 of 5: Remove VariantExtras (PR #2411)",
              kind: "layer",
            },
            {
              subject: "L3 of 5: Standard Schema v1 configs (PR #2413)",
              kind: "layer",
            },
            {
              subject: "L4 of 5: Add typed meta slot and context-first adds",
              kind: "layer",
              subtasks: [
                { subject: "Add typed meta slot on Registry", kind: "step" },
                { subject: "Strip hardcoded plugin fields from registry.ts", kind: "step" },
                { subject: "Switch adds to context-first", kind: "step" },
                { subject: "Update affected tests and pass checks", kind: "step" },
                { subject: "Publish L4 PR and run review", kind: "review" },
              ],
            },
            { subject: "L5 of 5: Enforce uniform 0-arg next()", kind: "layer" },
          ],
        },
        { subject: "#2400 Kysely-native SQL engine bridge", kind: "ticket" },
        { subject: "#2401 Slim sql hooks", kind: "ticket" },
        { subject: "#2402 Migrate sql raw strings", kind: "ticket" },
        { subject: "#2403 Migrate engine SQL strings", kind: "ticket" },
        { subject: "#2404 Consolidate micro-plugins", kind: "ticket" },
        { subject: "#2405 Ship Rung-1 plugin factories", kind: "ticket" },
        { subject: "#2406 Eliminate WeakMap side-channels", kind: "ticket" },
        { subject: "#2407 Prune duplicate public API surface", kind: "ticket" },
      ],
    }).state;

    // Complete L1..L3 (#2..#4) and first 3 steps of L4 (#6..#8); activate L4 step 4 (#9).
    for (const id of [2, 3, 4, 6, 7, 8]) {
      state = run(state, { action: "update", id, status: "completed", summary: `Finished #${id}` }).state;
    }
    state = run(state, {
      action: "update",
      id: 9,
      status: "in_progress",
      activeForm: "Updating existing tests",
    }).state;

    const overlay = new TodoOverlay(() => state, undefined, {
      repoWebUrl: "https://github.com/outputty/laygo",
      hyperlinks: true,
    });
    const rendered = overlay.renderWidget(plainTheme, 180).join("\n");

    // All 3 completed steps of L4 stay visible inside L4's subtree rather than moving to root "+3 more (3 completed)".
    assert.match(rendered, /│ {2}│ {2}├─ ✓ #6 ~Add typed meta slot on Registry~ \[step\]/);
    assert.match(rendered, /│ {2}│ {2}├─ ✓ #7 ~Strip hardcoded plugin fields from registry\.ts~ \[step\]/);
    assert.match(rendered, /│ {2}│ {2}├─ ✓ #8 ~Switch adds to context-first~ \[step\]/);
    assert.match(rendered, /│ {2}│ {2}├─ ◐ #9 Update affected tests and pass checks \[step\]/);
    assert.match(rendered, /│ {2}│ {2}└─ ○ #10 Publish L4 PR and run review \[review\]/);

    // Root overflow only hides the 3 tail pending root tickets (#2405..#2407), never completed subtasks of L4.
    assert.match(rendered, /└─ \+3 more \(3 pending\)$|└─ \+3 more \(3 pending\)\n$/);
    assert.doesNotMatch(rendered, /3 completed\)/);

    // Completed layers with PR URLs render clickable OSC 8 links showing only the PR number instead of [layer]; layers without a PR keep [layer].
    assert.match(
      rendered,
      /✓ #2 ~L1 of 5: Split src\/kernel\/engine\.ts \(PR #2410\)~ \x1b\]8;;https:\/\/github\.com\/outputty\/laygo\/pull\/2410\x1b\\PR #2410\x1b\]8;;\x1b\\ · Finished #2/,
    );
    assert.match(
      rendered,
      /✓ #3 ~L2 of 5: Remove VariantExtras \(PR #2411\)~ \x1b\]8;;https:\/\/github\.com\/outputty\/laygo\/pull\/2411\x1b\\PR #2411\x1b\]8;;\x1b\\ · Finished #3/,
    );
    assert.doesNotMatch(rendered, /#2[^\n]*\[layer\]/);
    assert.doesNotMatch(rendered, /#3[^\n]*\[layer\]/);
    assert.match(rendered, /#5 L4 of 5:[^\n]*\[layer\] \(3\/5\)/);
    assert.match(rendered, /#11 L5 of 5:[^\n]*\[layer\]/);
    // Ticket #2399 number is not confused with a PR URL.
    assert.match(rendered, /#1 #2399 Kernel cleanup[^\n]*\[ticket\]/);
  });

  test("validates task url mutations, parses GitHub remotes, detects terminal hyperlink support, and closes OSC 8 on truncation", () => {
    assert.equal(parseGitHubRepoWebUrl("git@github.com:outputty/laygo.git"), "https://github.com/outputty/laygo");
    assert.equal(parseGitHubRepoWebUrl("https://github.com/outputty/laygo.git"), "https://github.com/outputty/laygo");
    assert.equal(parseGitHubRepoWebUrl("ssh://git@github.com/outputty/pi.git"), "https://github.com/outputty/pi");
    assert.equal(formatTaskUrlLabel("https://github.com/outputty/laygo/pull/2416"), "PR #2416");
    assert.equal(formatTaskUrlLabel("https://github.com/outputty/laygo/pull/2416/files"), "PR #2416");
    assert.equal(formatTaskUrlLabel("https://gitlab.com/outputty/laygo/-/merge_requests/42"), "PR #42");
    assert.equal(formatTaskUrlLabel("https://example.com/spec"), "https://example.com/spec");

    assert.equal(supportsTerminalHyperlinks({ HERDR_ENV: "1" }), true);
    assert.equal(supportsTerminalHyperlinks({ TERM_PROGRAM: "ghostty" }), true);
    assert.equal(supportsTerminalHyperlinks({ TMUX: "/tmp/tmux-1000/default", TERM: "tmux-256color" }), false);
    assert.equal(supportsTerminalHyperlinks({ PI_HYPERLINKS: "0", HERDR_ENV: "1" }), false);

    // Invalid URLs are rejected; valid URLs persist, display in `get`, and can be cleared with null.
    const invalid = run(emptyTaskState(), {
      action: "create",
      subject: "L1",
      kind: "layer",
      url: "ftp://example.com/pr/1",
    });
    assert.match(invalid.error ?? "", /http:\/\/ or https:\/\//);

    let state = run(emptyTaskState(), {
      action: "create",
      subject: "L1",
      kind: "layer",
      url: "https://github.com/outputty/pi/pull/101",
    }).state;
    const got = run(state, { action: "get", id: 1 });
    assert.match(got.text, /url: https:\/\/github\.com\/outputty\/pi\/pull\/101/);
    assert.equal(
      resolveTaskPrUrl(state.tasks[0], "https://github.com/outputty/other"),
      "https://github.com/outputty/pi/pull/101",
    );

    // `/todos` command output, overlay, and modal show only `PR #<number>` instead of the full URL.
    const cmdOut = formatTodosCommandOutput(state);
    assert.match(cmdOut, /#1 L1 PR #101$/);
    assert.doesNotMatch(cmdOut, /\[layer\]|https:\/\/github\.com/);

    const ticketState = run(emptyTaskState(), {
      action: "create",
      subject: "#2400 Kysely-native SQL engine bridge (sql execution)",
      kind: "ticket",
      url: "https://github.com/outputty/laygo/pull/2416",
    }).state;
    const ticketRendered = new TodoOverlay(() => ticketState, undefined, { hyperlinks: true })
      .renderWidget(plainTheme, 120)
      .join("\n");
    assert.match(
      ticketRendered,
      /\[ticket\] \x1b\]8;;https:\/\/github\.com\/outputty\/laygo\/pull\/2416\x1b\\PR #2416\x1b\]8;;\x1b\\/,
    );
    assert.doesNotMatch(ticketRendered, /\[ticket\] https:\/\//);

    const modal = new TodoModalComponent({
      getState: () => state,
      tui: { requestRender: () => {}, terminal: { rows: 30 } },
      theme: plainTheme,
      hyperlinks: true,
      done: () => {},
    });
    const detailLines = modal.render(120).join("\n");
    assert.match(detailLines, /\x1b\]8;;https:\/\/github\.com\/outputty\/pi\/pull\/101\x1b\\PR #101\x1b\]8;;\x1b\\/);
    assert.doesNotMatch(detailLines, /\[layer\]/);

    state = run(state, { action: "update", id: 1, url: null }).state;
    assert.equal(state.tasks[0].url, undefined);

    // Truncating mid-OSC 8 hyperlink closes the hyperlink cleanly so it cannot bleed onto later rows.
    const linked =
      "PR \x1b]8;;https://github.com/outputty/pi/pull/101\x1b\\https://github.com/outputty/pi/pull/101\x1b]8;;\x1b\\ done";
    const clipped = truncateLine(linked, 18);
    assert.equal(visibleLength(clipped), 18);
    assert.ok(clipped.endsWith("…\x1b]8;;\x1b\\"), `expected closed OSC 8 in ${JSON.stringify(clipped)}`);
  });
});

describe("XState v5 machines, traffic-light blockable tickets, and collapsible runtime steps", () => {
  test("taskLifecycleMachine transitions pending.ready / pending.blocked / in_progress / completed / deleted", () => {
    const actor = createActor(taskLifecycleMachine, { input: { status: "pending", blocked: false } });
    actor.start();
    assert.equal(actor.getSnapshot().matches({ pending: "ready" }), true);
    assert.equal(visualStateFromLifecycleSnapshot(actor.getSnapshot()), "ready");

    actor.send({ type: "BLOCK" });
    assert.equal(actor.getSnapshot().matches({ pending: "blocked" }), true);
    assert.equal(visualStateFromLifecycleSnapshot(actor.getSnapshot()), "blocked");

    actor.send({ type: "UNBLOCK" });
    assert.equal(actor.getSnapshot().matches({ pending: "ready" }), true);

    actor.send({ type: "START" });
    assert.equal(actor.getSnapshot().matches("in_progress"), true);
    assert.equal(visualStateFromLifecycleSnapshot(actor.getSnapshot()), "active");

    actor.send({ type: "COMPLETE" });
    assert.equal(actor.getSnapshot().matches("completed"), true);
    assert.equal(visualStateFromLifecycleSnapshot(actor.getSnapshot()), "completed");

    actor.send({ type: "REOPEN", blocked: true });
    assert.equal(actor.getSnapshot().matches({ pending: "blocked" }), true);

    actor.send({ type: "DELETE" });
    assert.equal(actor.getSnapshot().matches("deleted"), true);
    assert.equal(visualStateFromLifecycleSnapshot(actor.getSnapshot()), "deleted");
    actor.stop();
  });

  test("todoAppMachine orchestrates parallel lifecycle, overlay panel/steps, and modal states", () => {
    const app = createTodoAppActor({ collapseSteps: false });
    assert.equal(app.getSnapshot().matches({ lifecycle: "idle" }), true);
    assert.equal(selectOverlayCollapsed(app.getSnapshot()), false);
    assert.equal(selectStepsCollapsed(app.getSnapshot()), false);
    assert.equal(app.getSnapshot().matches({ modal: "closed" }), true);

    app.send({ type: "SESSION_START", sessionId: "s1", state: emptyTaskState(), foreground: true });
    assert.equal(app.getSnapshot().matches({ lifecycle: { active: "empty" } }), true);

    app.send({
      type: "MUTATE",
      sessionId: "s1",
      action: "create",
      params: { action: "create", subject: "#100 First ticket", kind: "ticket" },
    });
    assert.equal(app.getSnapshot().matches({ lifecycle: { active: "populated" } }), true);

    app.send({ type: "TOGGLE_OVERLAY" });
    assert.equal(selectOverlayCollapsed(app.getSnapshot()), true);
    app.send({ type: "TOGGLE_STEPS" });
    assert.equal(selectStepsCollapsed(app.getSnapshot()), true);

    app.send({ type: "OPEN_MODAL", sessionId: "s1", taskId: 1 });
    assert.equal(app.getSnapshot().matches({ modal: "open" }), true);
    app.send({ type: "MODAL_EDIT", sessionId: "s1", taskId: 1 });
    assert.equal(app.getSnapshot().matches({ modal: "editing" }), true);
    app.send({ type: "ACTION_COMPLETE" });
    assert.equal(app.getSnapshot().matches({ modal: "closed" }), true);

    // Non-foreground subagent shutdown preserves foreground state.
    app.send({ type: "SESSION_SHUTDOWN", sessionId: "subagent-1" });
    assert.equal(app.getSnapshot().matches({ lifecycle: { active: "populated" } }), true);

    // Foreground shutdown resets lifecycle and panel.
    app.send({ type: "SESSION_SHUTDOWN", sessionId: "s1" });
    assert.equal(app.getSnapshot().matches({ lifecycle: "shutdown" }), true);
    assert.equal(selectOverlayCollapsed(app.getSnapshot()), false);
    app.stop();
  });

  test("highlights active items green, next unblocked items yellow, and blocked/completed items gray with auto-unblocking", () => {
    // Same-batch blockedBy + external blockedReason.
    let state = run(emptyTaskState(), {
      action: "create",
      tasks: [
        { subject: "#2400 Active ticket", kind: "ticket" },
        { subject: "#2401 Next unblocked ticket", kind: "ticket" },
        { subject: "#2402 Blocked by #1", kind: "ticket", blockedBy: [1] },
        { subject: "#2403 Externally blocked", kind: "ticket", blockedReason: "waiting on schema RFC" },
        { subject: "#2404 Done ticket", kind: "ticket" },
      ],
    }).state;
    state = run(state, { action: "update", id: 1, status: "in_progress" }).state;
    state = run(state, { action: "update", id: 5, status: "completed" }).state;

    // Verify visual states via both pure helper and XState taskLifecycleMachine.
    assert.equal(getTaskVisualState(state.tasks, state.tasks[0]), "active");
    assert.equal(resolveTaskLifecycle(state.tasks, state.tasks[0]).visualState, "active");
    assert.equal(getTaskVisualState(state.tasks, state.tasks[1]), "ready");
    assert.equal(getTaskVisualState(state.tasks, state.tasks[2]), "blocked");
    assert.equal(getTaskVisualState(state.tasks, state.tasks[3]), "blocked");
    assert.equal(getTaskVisualState(state.tasks, state.tasks[4]), "completed");
    assert.equal(formatBlockerTag(state.tasks, state.tasks[2]), "⛓ #1");
    assert.equal(formatBlockerTag(state.tasks, state.tasks[3]), "⛓ waiting on schema RFC");

    // Inherited blocking: a pending child under a blocked parent is also blocked (gray).
    state = run(state, { action: "create", parentId: 3, subject: "L1 under blocked ticket", kind: "layer" }).state;
    assert.equal(isTaskBlocked(state.tasks, state.tasks[5]), true);
    assert.equal(getTaskVisualState(state.tasks, state.tasks[5]), "blocked");

    const rendered = renderOverlayPage({
      state,
      collapsed: false,
      stepsCollapsed: false,
      width: 140,
      maxLines: 18,
      canInspect: true,
      theme: taggedTheme,
    }).lines.join("\n");

    // Green active, yellow ready, gray blocked + completed.
    assert.match(rendered, /<success>◐<\/success> <dim>#1<\/dim> <success>#2400 Active ticket<\/success>/);
    assert.match(rendered, /<warning>○<\/warning> <dim>#2<\/dim> <warning>#2401 Next unblocked ticket<\/warning>/);
    assert.match(rendered, /<dim>○<\/dim> <dim>#3<\/dim> <muted>#2402 Blocked by #1<\/muted>.*<dim>⛓ #1<\/dim>/);
    assert.match(
      rendered,
      /<dim>○<\/dim> <dim>#4<\/dim> <muted>#2403 Externally blocked<\/muted>.*<dim>⛓ waiting on schema RFC<\/dim>/,
    );
    assert.match(rendered, /<muted>✓<\/muted> <dim>#5<\/dim> ~<muted>#2404 Done ticket<\/muted>~/);

    // Completing blocker #1 automatically promotes #3 (and its child #6) from gray/blocked to yellow/ready and drops `⛓ #1`.
    state = run(state, { action: "update", id: 1, status: "completed" }).state;
    assert.equal(isTaskBlocked(state.tasks, state.tasks[2]), false);
    assert.equal(getTaskVisualState(state.tasks, state.tasks[2]), "ready");
    assert.equal(formatBlockerTag(state.tasks, state.tasks[2]), undefined);
    assert.equal(getTaskVisualState(state.tasks, state.tasks[5]), "ready");

    // Clearing blockedReason with null unblocks #4 into yellow/ready.
    state = run(state, { action: "update", id: 4, blockedReason: null }).state;
    assert.equal(state.tasks[3].blockedReason, undefined);
    assert.equal(getTaskVisualState(state.tasks, state.tasks[3]), "ready");

    // Heading shifts to yellow when no task is active but ready pending tasks remain, and gray when only blocked/done remain.
    const yellowHeading = renderOverlayPage({
      state,
      collapsed: false,
      stepsCollapsed: false,
      width: 120,
      maxLines: 18,
      canInspect: false,
      theme: taggedTheme,
    }).lines[0];
    assert.match(yellowHeading, /<warning>●<\/warning> <warning>Todos \(2\/6\)<\/warning>/);

    // Overflow prioritizes ready (yellow) pending root tickets ahead of blocked (gray) pending root tickets.
    const queue = run(emptyTaskState(), {
      action: "create",
      tasks: [
        { subject: "Blocked A", kind: "ticket", blockedReason: "ext-1" },
        { subject: "Blocked B", kind: "ticket", blockedReason: "ext-2" },
        { subject: "Ready C", kind: "ticket" },
        { subject: "Ready D", kind: "ticket" },
      ],
    }).state;
    const forest = buildTaskForest(queue.tasks, { includeDeleted: false, collapseCompletedParents: true });
    const layout = selectOverlayTreeLayout(forest, 3, queue.tasks);
    assert.deepEqual(
      layout.nodes.map((node) => node.task.subject),
      ["Ready C", "Ready D"],
    );
    assert.equal(layout.hiddenPending, 2);
  });

  test("distinguishes planned tasks/subtasks from collapsible runtime steps across OverlayPage, TaskListPage, and TaskDetailPage", () => {
    let state = run(emptyTaskState(), {
      action: "create",
      subject: "#2500 XState Todo App",
      kind: "ticket",
      subtasks: [
        {
          subject: "L1: Core state machine",
          kind: "layer",
          steps: [{ subject: "Write taskLifecycleMachine" }, { subject: "Write todoAppMachine" }],
        },
        { subject: "L2: Pages & components", kind: "layer" },
      ],
    }).state;
    // Also add a nested review runtime step under L1 (#2).
    state = run(state, {
      action: "create",
      parentId: 2,
      subject: "Run specialist PR review",
      kind: "review",
    }).state;
    state = run(state, {
      action: "update",
      id: 3,
      status: "completed",
      summary: "Shipped taskLifecycleMachine.",
    }).state;
    state = run(state, { action: "update", id: 4, status: "in_progress", activeForm: "Wiring todoAppMachine" }).state;

    // Planned tasks/subtasks vs runtime steps classification.
    assert.equal(isStepTask(state.tasks.find((t) => t.id === 1)), false);
    assert.equal(isStepTask(state.tasks.find((t) => t.id === 2)), false);
    assert.equal(isStepTask(state.tasks.find((t) => t.id === 3)), true);
    assert.equal(state.tasks.find((t) => t.id === 3).kind, "step");
    assert.equal(isStepTask(state.tasks.find((t) => t.id === 6)), true);
    assert.equal(hasCollapsibleSteps(state.tasks), true);

    // Collapsing steps in buildTaskForest hides runtime steps cleanly and tracks hiddenSteps rollup.
    const collapsedForest = buildTaskForest(state.tasks, {
      includeDeleted: false,
      collapseCompletedParents: false,
      collapseSteps: true,
    });
    assert.deepEqual(
      collapsedForest.map((node) => node.task.id),
      [1, 2, 5],
    );
    assert.deepEqual(collapsedForest[1].hiddenSteps, { total: 3, completed: 1, inProgress: 1, pending: 1 });

    // `list` with includeSteps: false omits runtime steps.
    const listNoSteps = run(state, { action: "list", includeSteps: false });
    assert.match(listNoSteps.text, /L1: Core state machine/);
    assert.doesNotMatch(listNoSteps.text, /Write taskLifecycleMachine/);

    // `get` separates planned subtasks and runtime steps.
    const getTicket = run(state, { action: "get", id: 1 });
    assert.match(getTicket.text, /role: task/);
    assert.match(getTicket.text, /subtasks \(0\/2\):/);
    const getLayer = run(state, { action: "get", id: 2 });
    assert.match(getLayer.text, /role: subtask/);
    assert.match(getLayer.text, /steps \(1\/3\):/);

    // OverlayPage renders clickable `[▾ steps]` and toggles to `[▸ steps]` without collapsing the whole widget.
    let widgetFactory;
    let renderCount = 0;
    const overlay = new TodoOverlay(
      () => state,
      () => {},
      { collapseSteps: false },
    );
    overlay.setUICtx({
      theme: plainTheme,
      setWidget: (_key, fn) => {
        widgetFactory = fn;
      },
    });
    overlay.update();
    const widget = widgetFactory({ requestRender: () => (renderCount += 1) }, plainTheme);

    const expandedLines = widget.render(120);
    assert.match(expandedLines[0], /\[▾ steps\]/);
    assert.match(expandedLines.join("\n"), /Write taskLifecycleMachine/);

    const stepsCol = expandedLines[0].indexOf("[▾ steps]");
    assert.ok(stepsCol > 0);
    widget.handleMouse({ type: "click", button: "left", x: stepsCol + 2, y: 0 });
    assert.equal(overlay.isStepsCollapsed(), true);
    assert.equal(overlay.isCollapsed(), false);

    const collapsedLines = widget.render(120);
    assert.match(collapsedLines[0], /\[▸ steps\]/);
    assert.match(collapsedLines.join("\n"), /L1: Core state machine \[layer\] \(1\/3 steps ▸\)/);
    assert.doesNotMatch(collapsedLines.join("\n"), /Write taskLifecycleMachine/);

    // Clicking the heading left of `[▸ steps]` collapses the whole widget.
    widget.handleMouse({ type: "click", button: "left", x: 3, y: 0 });
    assert.equal(overlay.isCollapsed(), true);
    assert.ok(renderCount >= 2);

    // TodoModalApp routes between TaskListPage (`route.list`) and TaskDetailPage (`route.detail`) via XState,
    // toggles steps with `s`, and renders separate `Subtasks` vs `Steps` sections.
    const modalResults = [];
    const modal = new TodoModalApp({
      getState: () => state,
      tui: { requestRender: () => {}, terminal: { rows: 34 } },
      theme: taggedTheme,
      done: (res) => modalResults.push(res),
    });
    assert.equal(modal.getSnapshot().matches({ route: "list", steps: "shown" }), true);

    const listExpanded = modal.render(200).join("\n");
    assert.match(listExpanded, /\[s\] Hide steps/);
    assert.match(listExpanded, /Write taskLifecycleMachine/);
    assert.match(listExpanded, /<success>L1: Core state machine<\/success>/);
    assert.match(listExpanded, /<warning>L2: Pages & components<\/warning>/);

    modal.handleInput("s");
    assert.equal(modal.getSnapshot().matches({ route: "list", steps: "hidden" }), true);
    const listCollapsed = modal.render(200).join("\n");
    assert.match(listCollapsed, /\[s\] Show steps/);
    assert.doesNotMatch(listCollapsed, /Write taskLifecycleMachine/);
    assert.match(listCollapsed, /\(1\/3 steps ▸\)/);

    // Open L1 (#2) detail page directly via XState route transition and verify separated Subtasks/Steps sections.
    state = run(state, { action: "create", parentId: 2, subject: "Sub-module contract", kind: "plan" }).state;
    modal.actor.send({ type: "OPEN_TASK", taskId: 2 });
    assert.equal(modal.getSnapshot().matches({ route: "detail" }), true);
    const detailText = modal.render(200).join("\n");
    assert.match(detailText, /Subtasks \(0\/1\)/);
    assert.match(detailText, /Sub-module contract/);
    assert.match(detailText, /Steps \(1\/3\)/);
    assert.match(detailText, /Write taskLifecycleMachine/);
    assert.match(detailText, /Run specialist PR review/);

    // Pressing `t` routes back to TaskListPage, and `Esc` closes cleanly.
    modal.handleInput("t");
    assert.equal(modal.getSnapshot().matches({ route: "list" }), true);
    modal.handleInput("\x1b");
    assert.deepEqual(modalResults, [{ action: "close" }]);
    modal.dispose();

    // Standalone page renderers work directly as pure page components.
    const standaloneList = renderTaskListPage({
      state,
      selectedIndex: 0,
      stepsCollapsed: true,
      scrollOffset: 0,
      viewportRows: 12,
      width: 100,
      hyperlinks: false,
      theme: plainTheme,
      onOpenTask: () => {},
      onEditTask: () => {},
      onToggleSteps: () => {},
    });
    assert.match(standaloneList.frame.lines.join("\n"), /\[s\] Show steps/);

    const standaloneDetail = renderTaskDetailPage({
      state,
      task: state.tasks.find((t) => t.id === 2),
      scrollOffset: 0,
      viewportRows: 18,
      width: 100,
      hyperlinks: false,
      theme: plainTheme,
      onEditTask: () => {},
      onDeleteTask: () => {},
      onGoParent: () => {},
      onStepTask: () => {},
      onShowList: () => {},
    });
    assert.match(standaloneDetail.frame.lines.join("\n"), /Subtasks \(0\/1\)/);
    assert.match(standaloneDetail.frame.lines.join("\n"), /Steps \(1\/3\)/);
  });

  test("registers Ctrl+Shift+E shortcut to toggle runtime steps via XState todoAppMachine", async () => {
    const shortcuts = new Map();
    const tools = new Map();
    let widgetFactory;
    const pi = {
      registerTool: (def) => tools.set(def.name, def),
      registerCommand: () => {},
      registerShortcut: (key, def) => shortcuts.set(key, def),
      appendEntry: () => {},
      on: () => {},
    };
    const appActor = orchestrateTodo(pi);
    assert.ok(shortcuts.has(DEFAULT_COLLAPSE_STEPS_KEY), `expected ${DEFAULT_COLLAPSE_STEPS_KEY} shortcut`);

    const ctx = {
      mode: "tui",
      hasUI: true,
      sessionManager: { getSessionId: () => "sess-shortcut", getBranch: () => [] },
      ui: {
        theme: plainTheme,
        setWidget: (key, fn) => {
          if (key === WIDGET_KEY) widgetFactory = fn;
        },
        notify: () => {},
      },
    };
    await tools.get(TOOL_NAME).execute(
      "c1",
      {
        action: "create",
        subject: "#900 Feature",
        kind: "ticket",
        steps: [{ subject: "Step A" }],
      },
      undefined,
      undefined,
      ctx,
    );
    const widget = widgetFactory({ requestRender: () => {} }, plainTheme);
    assert.match(widget.render(100).join("\n"), /Step A/);

    shortcuts.get(DEFAULT_COLLAPSE_STEPS_KEY).handler(ctx);
    assert.equal(selectStepsCollapsed(appActor.getSnapshot()), true);
    assert.doesNotMatch(widget.render(100).join("\n"), /Step A/);

    shortcuts.get(DEFAULT_COLLAPSE_STEPS_KEY).handler(ctx);
    assert.equal(selectStepsCollapsed(appActor.getSnapshot()), false);
    assert.match(widget.render(100).join("\n"), /Step A/);
    appActor.stop();
  });

  test("TodoParamsSchema and RespondParamsSchema project cleanly through pi-antigravity-acp-provider without unsupported keywords", async () => {
    const schemaSrc = join(ROOT, "node_modules/pi-antigravity-acp-provider/src/mcp/schema.ts");
    assert.equal(existsSync(schemaSrc), true, "expected installed pi-antigravity-acp-provider schema projector");
    const tmpSchema = join(tmpdir(), `outputty-antigravity-schema-${process.pid}-${Date.now()}.ts`);
    copyFileSync(schemaSrc, tmpSchema);
    try {
      const { projectToolSchema } = await import(tmpSchema);
      const todoProjection = projectToolSchema(TodoParamsSchema);
      assert.equal(
        "schema" in todoProjection,
        true,
        `todo schema omitted by Antigravity: ${JSON.stringify(todoProjection)}`,
      );
      assert.equal(todoProjection.schema.type, "object");
      assert.equal(todoProjection.schema.properties.metadata.type, "object");
      assert.equal(todoProjection.schema.properties.metadata.additionalProperties, true);

      const respondProjection = projectToolSchema(RespondParamsSchema);
      assert.equal(
        "schema" in respondProjection,
        true,
        `respond schema omitted by Antigravity: ${JSON.stringify(respondProjection)}`,
      );
    } finally {
      unlinkSync(tmpSchema);
    }
  });
});
