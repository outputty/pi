/**
 * Question board CQRS service split strictly into read-only `queries` and void-returning `commands`.
 */
import { setBlockingQuestions } from "../../lib/shared.ts";
import {
  blockingQuestionCodesLabel,
  formatQuestionChanged,
  formatQuestionFinalPayload,
  formatQuestionUndone,
  formatSelectedOptions,
  readAddressed,
  readOptionAnswer,
  type AddressedLine,
} from "../domain/questions.ts";
import type { BoardCounts, BoardQuestion, BoardRecord, BoardStatus, PiqadoEvent } from "../domain/types.ts";

export interface QuestionsClientPort {
  readonly workspace: string;
  readonly queries: {
    boardStatus(): Promise<BoardStatus>;
    board(): Promise<BoardRecord>;
  };
  readonly commands: {
    answerQuestion(code: string, answer: string, notes?: string): Promise<void>;
    askQuestion(code: string, text: string): Promise<void>;
    focusBoard(code?: string): Promise<void>;
  };
}

export interface QuestionsService {
  readonly queries: {
    counts(): BoardCounts;
    all(): BoardQuestion[];
    selectedOptions(): ReadonlyMap<string, ReadonlySet<number>>;
    hasAttention(): boolean;
    isAskPendingSync(): boolean;
    blockingCodesLabel(): string;
    parseAddressed(text: string): AddressedLine | undefined;
    draftSelection(code: string): number[];
  };
  readonly commands: {
    sync(options?: { surfaceNewQuestions?: boolean }): Promise<void>;
    markAskPending(): void;
    clearAskPending(): void;
    handleEvent(event: PiqadoEvent): Promise<void>;
    toggleDraftOption(code: string, optionIndex: number): void;
    submitOptions(code: string, optionIndices: readonly number[]): Promise<void>;
    submitAddressed(line: AddressedLine): Promise<void>;
    clearAttention(): void;
    markArchived(cwd?: string): void;
    reset(cwd?: string): void;
  };
}

export function createQuestionsService(deps: {
  getClient: () => QuestionsClientPort | undefined;
  getCwd: () => string | undefined;
  onSurfacePanel: () => void;
  onChanged: () => void;
  onSteer: (customType: string, content: string) => void;
  onNotify: (message: string, level: "info" | "warning" | "error") => void;
}): QuestionsService {
  let counts: BoardCounts = { open: 0, blocking: 0 };
  let boardQuestions: BoardQuestion[] = [];
  let knownOpenCodes = new Set<string>();
  let initialized = false;
  let needsAttention = false;
  let askPendingSync = false;
  let fastSyncTimers: ReturnType<typeof setTimeout>[] = [];
  const multiSelections = new Map<string, Set<number>>();

  const clearTimers = () => {
    for (const timer of fastSyncTimers) clearTimeout(timer);
    fastSyncTimers = [];
  };

  const applyStatus = (
    status: Partial<BoardStatus>,
    fullQuestions?: BoardQuestion[],
    options: { surfaceNewQuestions?: boolean } = {},
  ) => {
    counts = {
      open: typeof status.open === "number" ? status.open : counts.open,
      blocking: typeof status.blocking === "number" ? status.blocking : counts.blocking,
    };
    setBlockingQuestions(deps.getCwd(), counts.blocking);

    if (fullQuestions !== undefined) boardQuestions = fullQuestions;
    else if (counts.open === 0) boardQuestions = [];

    const openCodes =
      fullQuestions !== undefined
        ? fullQuestions.filter((q) => q.status === "open").map((q) => q.code)
        : status.questions
          ? Object.keys(status.questions).slice(0, counts.open)
          : [];

    const hasNewOpen =
      (openCodes.length > 0 && (initialized ? openCodes.some((code) => !knownOpenCodes.has(code)) : true)) ||
      (!initialized && counts.open > 0);
    initialized = true;
    knownOpenCodes = new Set(openCodes);
    for (const code of [...multiSelections.keys()]) {
      if (!knownOpenCodes.has(code)) multiSelections.delete(code);
    }

    if (counts.open === 0) {
      needsAttention = false;
    } else if (hasNewOpen) {
      needsAttention = true;
      if (options.surfaceNewQuestions) deps.onSurfacePanel();
    }
    deps.onChanged();
  };

  const sync = async (options: { surfaceNewQuestions?: boolean } = {}): Promise<void> => {
    const client = deps.getClient();
    if (!client) return;
    try {
      const status = await client.queries.boardStatus();
      let fullQuestions: BoardQuestion[] | undefined;
      if (typeof status.open === "number" && status.open > 0) {
        try {
          const board = await client.queries.board();
          if (Array.isArray(board.questions)) fullQuestions = board.questions;
        } catch {
          // Graceful fallback when daemon/mock only implements board.status.
        }
      } else if (status.open === 0) {
        fullQuestions = [];
      }
      applyStatus(status, fullQuestions, options);
    } catch {
      // Initial board sync is best-effort.
    }
  };

  const submitOptions = async (code: string, optionIndices: readonly number[]): Promise<void> => {
    const client = deps.getClient();
    if (!client) return;
    const question = boardQuestions.find((entry) => entry.code === code);
    const formatted = formatSelectedOptions(question, optionIndices);
    try {
      await client.commands.answerQuestion(code, formatted);
      multiSelections.delete(code);
      await sync();
      deps.onNotify(`Answered ${code}: ${formatted}`, "info");
    } catch (error) {
      multiSelections.delete(code);
      deps.onChanged();
      deps.onNotify((error as Error).message, "error");
    }
  };

  return {
    queries: {
      counts: () => counts,
      all: () => boardQuestions,
      selectedOptions: () => multiSelections,
      hasAttention: () => needsAttention,
      isAskPendingSync: () => askPendingSync,
      blockingCodesLabel: () => blockingQuestionCodesLabel(boardQuestions, counts),
      parseAddressed: readAddressed,
      draftSelection: (code) => [...(multiSelections.get(code) ?? [])].sort((a, b) => a - b),
    },
    commands: {
      sync,
      markAskPending() {
        askPendingSync = true;
        clearTimers();
        for (const delayMs of [120, 500]) {
          const timer = setTimeout(() => void sync({ surfaceNewQuestions: true }), delayMs);
          timer.unref?.();
          fastSyncTimers.push(timer);
        }
      },
      clearAskPending() {
        askPendingSync = false;
      },
      async handleEvent(event) {
        const payload =
          event.data.data && typeof event.data.data === "object" && !Array.isArray(event.data.data)
            ? (event.data.data as Record<string, unknown>)
            : event.data;
        switch (event.type) {
          case "question_final":
            deps.onSteer("question-final", formatQuestionFinalPayload(payload));
            await sync({ surfaceNewQuestions: true });
            break;
          case "question_changed":
            deps.onSteer("question-changed", formatQuestionChanged(payload));
            await sync({ surfaceNewQuestions: true });
            break;
          case "question_undone":
            deps.onSteer("question-undone", formatQuestionUndone(payload));
            await sync({ surfaceNewQuestions: true });
            break;
          case "summary_steer": {
            const text = typeof payload.text === "string" ? payload.text : "";
            if (text) deps.onSteer("summary-steer", text);
            break;
          }
          case "board_updated":
          case "question_asked":
          case "question_reopened":
          case "question_dropped":
          case "board_archived":
            await sync({ surfaceNewQuestions: true });
            break;
        }
      },
      toggleDraftOption(code, optionIndex) {
        const selected = multiSelections.get(code) ?? new Set<number>();
        if (selected.has(optionIndex)) selected.delete(optionIndex);
        else selected.add(optionIndex);
        multiSelections.set(code, selected);
        needsAttention = false;
        deps.onChanged();
      },
      submitOptions,
      async submitAddressed(line) {
        const client = deps.getClient();
        if (!client) throw new Error("piqado is not connected. Run /piqado status to check daemon state.");
        if (!line.rest) {
          await client.commands.focusBoard(line.code);
          return;
        }
        if (/^=\s*/.test(line.rest)) {
          const answer = line.rest.replace(/^=\s*/, "").trim();
          if (!answer) throw new Error("Type your answer after the =, such as @Q1 = JSON lines");
          await client.commands.answerQuestion(line.code, answer);
          await sync();
          return;
        }
        const question = boardQuestions.find((entry) => entry.code === line.code);
        const picked = readOptionAnswer(question?.options?.length ?? 26, line.rest);
        if (picked) {
          await client.commands.answerQuestion(
            line.code,
            String.fromCharCode(65 + picked.option),
            picked.notes || undefined,
          );
          await sync();
          return;
        }
        await client.commands.askQuestion(line.code, line.rest);
      },
      clearAttention() {
        needsAttention = false;
      },
      markArchived(cwd) {
        counts = { open: 0, blocking: 0 };
        setBlockingQuestions(cwd, 0);
        boardQuestions = [];
        knownOpenCodes.clear();
        needsAttention = false;
        deps.onChanged();
      },
      reset(cwd) {
        clearTimers();
        setBlockingQuestions(cwd, 0);
        counts = { open: 0, blocking: 0 };
        boardQuestions = [];
        knownOpenCodes.clear();
        initialized = false;
        needsAttention = false;
        multiSelections.clear();
        askPendingSync = false;
      },
    },
  };
}
