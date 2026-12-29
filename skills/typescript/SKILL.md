---
name: typescript
description: 'TypeScript rules: validation and narrowing, TSDoc, targeted tests, and non-obvious type traps. Use for /skill:typescript, "typecheck this", or when writing, reviewing or typechecking TypeScript (.ts, .tsx, .mts).'
---

# Write TypeScript that holds its types

Extends `../../system/code.md` (and `<repo>/code.md`) with TypeScript-specific rules: honest types, minimal annotations, fast checks. Each bold label is a rule group `review` checks.

## 1. Validation & narrowing

**Parse once at the boundary; narrow without lying to the compiler.**

- **Validation & narrowing.** Parse unchecked input once at the public entry (e.g. Zod); use `asserts value is T` or `node:assert` for invariants, type guards (`value is T`) when both outcomes are valid, and refactor types instead of `as unknown as T` or `!`.

## 2. TSDoc & comments

**Use ASD-STE100. State why, show a justifying use case, never restate types.**

- **TSDoc.** Write all code comments and TSDoc in **ASD-STE100** (Simplified Technical English). Use `/** ... */` with an opening that explains **why** the unit exists and an `@example` showing a realistic use case that justifies why the unit exists (never toy input permutations - put input permutations in tests); add `@param`, `@returns`, or `@throws` only for constraints or semantics the signature does not show.

## 3. Tests

**Run only the tests your edit reaches.**

- **Tests.** Run targeted tests (using the repo's configured targeted/related test runner in `.pi/setup.json` or `package.json`) after edits; run the full suite only for overarching changes.

## 4. Type traps

**Prevent silent type-system bugs before they compile.**

- **Type traps.** Prefer small, composable types over deeply nested type-level gymnastics. Treat `TS2578` as a broken negative probe; declare callbacks returning `void` / `Promise<void>`; wrap indexed-access conditional types as `[T[K]] extends [U]` to avoid unintended distribution; attach `.catch(() => {})` to promises awaited later; use `return await` inside `await using`; omit `baseUrl` for TS 7 (`TS5102`).
