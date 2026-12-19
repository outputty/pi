/**
 * Session steering CQRS service split strictly into read-only `queries` and void-returning `commands`.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resolve } from "node:path";
import type { SteeringStore } from "../adapters/steering-store.ts";
import {
  activeRuleTexts,
  digestRules,
  estimateSteeringTokens,
  formatSteeringPromptBlock,
  STEERING_ENTRY_TYPE,
} from "../domain/steering.ts";
import type { RepoSteeringPointer, SteeringRule } from "../domain/types.ts";

export interface SteeringService {
  readonly queries: {
    rules(): SteeringRule[];
    activeTexts(): string[];
    file(): string;
    hasAttention(): boolean;
    promptBlock(): string;
    tokenEstimate(): number;
    ruleAt(indexOneBased: number): SteeringRule | undefined;
    isEnabledRule(raw: string): boolean;
  };
  readonly commands: {
    loadSession(ctx: Partial<ExtensionContext> | undefined): void;
    syncDisk(): void;
    addRule(raw: string): void;
    toggleRule(indexOneBased: number, enabled?: boolean): void;
    removeRule(indexOneBased: number): void;
    clearRules(): void;
    clearAttention(): void;
  };
}

export function createSteeringService(deps: {
  store: SteeringStore;
  appendEntry?: (customType: string, data: Record<string, unknown>) => void;
  onAttention?: () => void;
}): SteeringService {
  let currentDir = "";
  let currentSessionId = "default";
  let currentFile = "default.md";
  let currentCommonDir: string | null = null;
  let currentIsOrchestrator = false;
  let currentSessionName: string | undefined;
  let currentParentSessionFile: string | undefined;
  let cachedPointer: RepoSteeringPointer | null = null;
  let persistedToDisk = false;
  let needsAttention = false;
  let ownRules: SteeringRule[] = [];
  let rules: SteeringRule[] = [];

  const mergeRuleSources = (): SteeringRule[] => {
    const merged = new Map<string, SteeringRule>();
    const put = (item: SteeringRule) => {
      if (merged.has(item.text)) merged.delete(item.text);
      merged.set(item.text, item);
    };

    const seenSourceFiles = new Set<string>([resolve(currentFile)]);
    let pointer = cachedPointer;
    if (currentCommonDir) {
      const pointerOnDisk = deps.store.queries.pointer(currentDir, currentCommonDir);
      if (pointerOnDisk?.file) {
        pointer = pointerOnDisk;
      } else if (!pointer?.file) {
        pointer = deps.store.queries.pointerCandidate(currentDir, currentCommonDir);
      }
    }
    if (pointer?.file) {
      const orchFile = resolve(pointer.file);
      const orchRules = !seenSourceFiles.has(orchFile) ? deps.store.queries.fileRules(orchFile) : null;
      if (orchRules) {
        seenSourceFiles.add(orchFile);
        for (const rule of orchRules) put({ ...rule, source: "orchestrator", sourceFile: orchFile });
      }
    }

    for (const parentFile of deps.store.queries.ancestorFiles(currentParentSessionFile, currentDir, currentFile)) {
      const resolvedParent = resolve(parentFile);
      if (seenSourceFiles.has(resolvedParent)) continue;
      const parentRules = deps.store.queries.fileRules(resolvedParent);
      if (!parentRules) continue;
      seenSourceFiles.add(resolvedParent);
      for (const rule of parentRules) put({ ...rule, source: "parent", sourceFile: resolvedParent });
    }

    for (const rule of ownRules) {
      put({ text: rule.text, enabled: rule.enabled, source: "self", sourceFile: resolve(currentFile) });
    }
    return [...merged.values()];
  };

  const persist = () => {
    deps.store.commands.writeFileRules(currentFile, ownRules);
    persistedToDisk = true;
    deps.appendEntry?.(STEERING_ENTRY_TYPE, { file: currentFile, rules: ownRules.map((rule) => ({ ...rule })) });
    if (currentIsOrchestrator && currentCommonDir && ownRules.length > 0) {
      const pointer: RepoSteeringPointer = {
        commonDir: currentCommonDir,
        sessionId: currentSessionId,
        file: currentFile,
        sessionName: currentSessionName,
      };
      deps.store.commands.writePointer(currentDir, currentCommonDir, pointer);
      cachedPointer = pointer;
    }
  };

  const mutateRule = (indexOneBased: number, mode: "toggle" | "remove", enabled?: boolean): void => {
    const idx = indexOneBased - 1;
    if (!Number.isInteger(idx) || idx < 0 || idx >= rules.length) return;
    const target = rules[idx];
    const isOwn =
      !target.source || target.source === "self" || resolve(target.sourceFile ?? currentFile) === resolve(currentFile);
    if (isOwn) {
      const ownIdx = ownRules.findIndex((entry) => entry.text === target.text);
      if (ownIdx < 0) return;
      if (mode === "remove") {
        ownRules = ownRules.filter((_, i) => i !== ownIdx);
      } else {
        const nextEnabled = typeof enabled === "boolean" ? enabled : !ownRules[ownIdx].enabled;
        ownRules = ownRules.map((r, i) => (i === ownIdx ? { ...r, enabled: nextEnabled } : r));
      }
      persist();
      rules = mergeRuleSources();
      needsAttention = true;
      deps.onAttention?.();
      return;
    }
    const sourceRules = target.sourceFile ? deps.store.queries.fileRules(target.sourceFile) : null;
    if (!target.sourceFile || !sourceRules) return;
    const sourceIdx = sourceRules.findIndex((entry) => entry.text === target.text);
    if (sourceIdx < 0) return;
    if (mode === "remove") {
      sourceRules.splice(sourceIdx, 1);
    } else {
      const nextEnabled = typeof enabled === "boolean" ? enabled : !sourceRules[sourceIdx].enabled;
      sourceRules[sourceIdx] = { ...sourceRules[sourceIdx], enabled: nextEnabled };
    }
    deps.store.commands.writeFileRules(target.sourceFile, sourceRules);
    rules = mergeRuleSources();
    needsAttention = true;
    deps.onAttention?.();
  };

  return {
    queries: {
      rules: () => rules.map((rule) => ({ ...rule })),
      activeTexts: () => activeRuleTexts(rules),
      file: () => currentFile,
      hasAttention: () => needsAttention,
      promptBlock: () => formatSteeringPromptBlock(rules),
      tokenEstimate: () => estimateSteeringTokens(rules),
      ruleAt: (indexOneBased) => {
        const idx = indexOneBased - 1;
        return Number.isInteger(idx) && idx >= 0 && idx < rules.length ? { ...rules[idx] } : undefined;
      },
      isEnabledRule: (raw) => {
        const clean = raw.replace(/\s+/g, " ").trim();
        return Boolean(clean && ownRules.some((entry) => entry.text === clean && entry.enabled));
      },
    },
    commands: {
      loadSession(ctx) {
        const resolved = deps.store.queries.sessionContext(ctx);
        currentDir = resolved.dir;
        currentSessionId = resolved.sessionId;
        currentFile = resolved.file;
        currentCommonDir = resolved.commonDir;
        currentSessionName = resolved.sessionName;
        currentParentSessionFile = resolved.parentSessionFile;
        currentIsOrchestrator = resolved.isOrchestrator;

        cachedPointer = resolved.commonDir
          ? (deps.store.queries.pointer(currentDir, resolved.commonDir) ??
            deps.store.queries.pointerCandidate(currentDir, resolved.commonDir))
          : null;
        if (cachedPointer && resolved.commonDir && !deps.store.queries.pointer(currentDir, resolved.commonDir)) {
          deps.store.commands.writePointer(currentDir, resolved.commonDir, cachedPointer);
        }

        const diskRules = deps.store.queries.fileRules(currentFile);
        if (diskRules) {
          ownRules = diskRules;
          persistedToDisk = true;
        } else {
          ownRules = deps.store.queries.branchRules(ctx);
          persistedToDisk = false;
          if (ownRules.length > 0) {
            deps.store.commands.writeFileRules(currentFile, ownRules);
            persistedToDisk = true;
          }
        }

        if (currentIsOrchestrator && currentCommonDir && ownRules.length > 0) {
          const pointer: RepoSteeringPointer = {
            commonDir: currentCommonDir,
            sessionId: currentSessionId,
            file: currentFile,
            sessionName: currentSessionName,
          };
          deps.store.commands.writePointer(currentDir, currentCommonDir, pointer);
          cachedPointer = pointer;
        }
        rules = mergeRuleSources();
      },
      syncDisk() {
        const diskRules = deps.store.queries.fileRules(currentFile);
        if (diskRules) {
          ownRules = diskRules;
          persistedToDisk = true;
        } else if (persistedToDisk) {
          ownRules = [];
          persistedToDisk = false;
        }
        const nextRules = mergeRuleSources();
        const changed = digestRules(nextRules) !== digestRules(rules);
        rules = nextRules;
        if (changed) needsAttention = true;
      },
      addRule(raw) {
        const rule = raw.replace(/\s+/g, " ").trim();
        if (!rule) return;
        if (currentIsOrchestrator && !deps.store.queries.fileRules(currentFile) && ownRules.length === 0) {
          const inherited = rules.filter((entry) => entry.source === "orchestrator");
          if (inherited.length > 0) ownRules = inherited.map((e) => ({ text: e.text, enabled: e.enabled }));
        }
        const existing = ownRules.find((entry) => entry.text === rule);
        if (existing) {
          if (existing.enabled) return;
          ownRules = ownRules.map((entry) => (entry.text === rule ? { ...entry, enabled: true } : entry));
        } else {
          ownRules = [...ownRules, { text: rule, enabled: true }];
        }
        persist();
        rules = mergeRuleSources();
        needsAttention = true;
        deps.onAttention?.();
      },
      toggleRule: (indexOneBased, enabled) => mutateRule(indexOneBased, "toggle", enabled),
      removeRule: (indexOneBased) => mutateRule(indexOneBased, "remove"),
      clearRules() {
        const hadRules = rules.length > 0;
        ownRules = [];
        persist();
        rules = mergeRuleSources();
        if (hadRules) {
          needsAttention = true;
          deps.onAttention?.();
        }
      },
      clearAttention() {
        needsAttention = false;
      },
    },
  };
}
