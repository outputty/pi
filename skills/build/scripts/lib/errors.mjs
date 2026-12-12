/** Which errors of a check run are new: the ones a run on the ticket's base commit does not show. */

const ANSI = /\x1b\[[0-9;]*m/g;
const ERROR_LINE = /error|✖|✗|warn|fail|not ok/i;
const SUMMARY_LINE = /^\W*(Test Files|Tests|Type Errors|Failed Tests)\b.*\d/;

/** One output line with colours, line and column numbers removed, so the same error at a moved line matches. */
export function normalizeLine(line) {
  return line
    .replace(ANSI, "")
    .replace(/:\d+(:\d+)?/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The lines of a check's output that report a problem, as printed. */
export function errorLines(output) {
  return (
    output
      .split("\n")
      .map((line) => line.replace(ANSI, "").trimEnd())
      // A summary line counts tests, so the head's count differs from the base's whenever a test is added.
      .filter((line) => ERROR_LINE.test(line) && !SUMMARY_LINE.test(line))
  );
}

/** The problem lines of the run at the head that the run at the base did not print. */
export function newErrors(headOutput, baseOutput) {
  const known = new Set(errorLines(baseOutput).map(normalizeLine));
  return errorLines(headOutput).filter((line) => !known.has(normalizeLine(line)));
}

/** The new failures of a head run that exited non-zero, given the base's run of the same command: each is `{ code, output }`. */
export function newFailures(head, base) {
  const fresh = newErrors(head.output, base.output);
  // A base that exits 0 has no failure the head could share, so a failing head is new even when no line reads as an error.
  if (fresh.length || base.code !== 0) return fresh;
  return ["exit " + head.code + " where the base exits 0, with no error line: read the log"];
}
