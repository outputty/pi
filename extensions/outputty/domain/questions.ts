/** Pure domain helpers for question addressing, option parsing, blocking labels, and answer formatting. */
import type { BoardCounts, BoardQuestion } from "./types.ts";

const ADDRESSED = /^@(q\d+[a-z]*)(?:\s+([\s\S]*))?$/i;

export interface AddressedLine {
  code: string;
  rest: string;
}

/** Reads a line starting with a question's code, in any case: `@Q1A` names `Q1a`. */
export function readAddressed(text: string): AddressedLine | undefined {
  const match = ADDRESSED.exec(text.trim());
  if (!match) return undefined;
  const [, raw, rest = ""] = match;
  return { code: "Q" + raw.slice(1).toLowerCase(), rest: rest.trim() };
}

/** Reads an answer picking an option letter and any notes, e.g. `B keep CSV`. */
export function readOptionAnswer(optionCount: number, rest: string): { option: number; notes: string } | undefined {
  if (!optionCount) return undefined;
  const match = /^([a-z])(?:\s+([\s\S]*))?$/i.exec(rest.trim());
  if (!match) return undefined;
  const option = match[1].toUpperCase().charCodeAt(0) - 65;
  if (option < 0 || option >= optionCount) return undefined;
  return { option, notes: (match[2] ?? "").trim() };
}

export function openQuestionCodesLabel(questions: readonly BoardQuestion[], counts: BoardCounts): string {
  const open = questions.filter((q) => q.status === "open").map((q) => q.code);
  return open.length > 0 ? open.join(", ") : `${counts.open} open`;
}

export function formatOpenQuestionsSystemPrompt(openCount: number, codesLabel: string): string {
  return `## Open Board Questions\n${openCount} open question(s) (${codesLabel}) are on the piqado board. You decide how to handle them (inspect, discuss with the user, answer, revise, or drop via piqado) and whether any question affects your next step — open questions never block tools.`;
}

export function formatSelectedOptions(question: BoardQuestion | undefined, optionIndices: readonly number[]): string {
  return [...optionIndices]
    .sort((a, b) => a - b)
    .map((idx) => {
      const letter = String.fromCharCode(65 + idx);
      const label = question?.options?.[idx]?.label?.trim();
      return label ? `${letter}. ${label}` : letter;
    })
    .join("; ");
}

export function formatQuestionFinal(data: Record<string, unknown>): string {
  if (typeof data.message === "string" && data.message) return data.message;
  const code = typeof data.code === "string" ? data.code : "Q?";
  const question = typeof data.question === "string" ? ` (${data.question})` : "";
  const answer = typeof data.answer === "string" ? data.answer : "";
  const notes = typeof data.notes === "string" && data.notes ? ` — ${data.notes}` : "";
  return `The user answered ${code}${question}: ${answer}${notes}.`;
}

export function formatQuestionFinalPayload(data: Record<string, unknown>): string {
  if (Array.isArray(data.questions) && data.questions.length > 0) {
    return data.questions
      .filter((q): q is Record<string, unknown> => Boolean(q) && typeof q === "object")
      .map((q) => formatQuestionFinal(q))
      .join("\n");
  }
  return formatQuestionFinal(data);
}

export function formatQuestionChanged(data: Record<string, unknown>): string {
  if (typeof data.message === "string" && data.message) return data.message;
  const code = typeof data.code === "string" ? data.code : "Q?";
  const question = typeof data.question === "string" ? ` (${data.question})` : "";
  const answer = typeof data.answer === "string" ? data.answer : "";
  const notes = typeof data.notes === "string" && data.notes ? ` — ${data.notes}` : "";
  return `The user changed their answer to ${code}${question}: ${answer}${notes}.`;
}

export function formatQuestionUndone(data: Record<string, unknown>): string {
  if (typeof data.message === "string" && data.message) return data.message;
  const code = typeof data.code === "string" ? data.code : "Q?";
  const question = typeof data.question === "string" ? ` (${data.question})` : "";
  const undone = typeof data.undone === "string" ? data.undone : "";
  const dependents = Array.isArray(data.dependents)
    ? data.dependents.filter((d): d is string => typeof d === "string")
    : [];
  return [
    `The user undid their answer to ${code}${question}${undone ? `; it was: ${undone}` : ""}. ${code} is open again.`,
    ...(dependents.length ? [`${dependents.join(", ")} waited for it and are open again too.`] : []),
    "Find every other answer, question, and piece of work that relied on it, reopen any answer that no longer holds, and correct any work built on the undone answer.",
  ].join("\n");
}
