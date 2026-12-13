---
name: typescript
description: 'TypeScript rules: validation and narrowing, TSDoc, targeted tests, and non-obvious type traps. Use for /skill:typescript, "typecheck this", or when writing, reviewing or typechecking TypeScript (.ts, .tsx, .mts).'
---

# Write TypeScript that holds its types

These rules keep TypeScript honest about its types and quick to check. Each bold label is a rule group the audit checks.

## Rule groups

1. **Validation & narrowing.** Parse unchecked input once at the public entry (e.g., Zod); use `asserts value is T` or `node:assert` for invariants, type guards (`value is T`) when both outcomes are valid, and refactor types instead of `as unknown as T` or `!`.
2. **TSDoc.** Use `/** ... */` with a plain-English opening explaining **why** the unit exists and an `@example`; add `@param`, `@returns`, or `@throws` only for constraints or semantics the TypeScript signature does not already show.
3. **Tests.** Run targeted tests (`vitest run --sinceLastRun` or `vitest related <files> --run`) after edits; run the full suite only for overarching changes.
4. **Type traps.** Treat `TS2578` as a broken negative probe; declare callbacks returning `void` / `Promise<void>`; wrap indexed-access conditional types as `[T[K]] extends [U]` to avoid unintended distribution; attach `.catch(() => {})` to promises awaited later; use `return await` inside `await using`; omit `baseUrl` for TS 7 (`TS5102`).
