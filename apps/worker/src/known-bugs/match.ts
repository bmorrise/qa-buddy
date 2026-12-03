import type { KnownBugState, KnownBugTest, TestCaseResult, TestResults } from "@qa-buddy/shared";
import type { ExpectedFailureDeclaration, TitlePart } from "./scan.js";

/**
 * What each runner reports when an expected-failure test passes, which means
 * the bug it tracks looks fixed.
 */
const NOW_PASSING_MESSAGES = [
  "Expect test to fail", // Vitest it.fails
  "Failing test passed even though it was supposed to fail" // Jest it.failing
];

/**
 * Matches each declaration to the run's results by file, describe path and
 * title, and works out whether its bug is still there. Pass `null` results when
 * the app produced no structured report: every test is then `not-run`.
 */
export function matchKnownBugs(
  declarations: ExpectedFailureDeclaration[],
  results: TestResults | null
): KnownBugTest[] {
  const casesByFile = new Map<string, TestCaseResult[]>();
  for (const testCase of results?.testCases ?? []) {
    if (!testCase.filePath) continue;
    const cases = casesByFile.get(testCase.filePath) ?? [];
    cases.push(testCase);
    casesByFile.set(testCase.filePath, cases);
  }

  return declarations.map((declaration) => {
    const name = matcher(declaration.name, declaration.each);
    const ancestors = declaration.ancestorTitles.map((title) => matcher(title, false));
    const matched = (casesByFile.get(declaration.filePath) ?? []).filter(
      (testCase) =>
        name(testCase.name) &&
        testCase.ancestorTitles.length === ancestors.length &&
        ancestors.every((ancestor, index) => ancestor(testCase.ancestorTitles[index] ?? ""))
    );
    return {
      filePath: declaration.filePath,
      line: declaration.line,
      runner: declaration.runner,
      name: declaration.name.text,
      ancestorTitles: declaration.ancestorTitles.map((title) => title.text),
      ticketKeys: declaration.ticketKeys,
      comment: declaration.comment,
      parameterized: declaration.each || declaration.name.dynamic,
      state: stateOf(matched),
      matchedResults: matched.length
    };
  });
}

function stateOf(matched: TestCaseResult[]): KnownBugState {
  if (matched.length === 0) return "not-run";
  const failed = matched.filter((testCase) => testCase.status === "failed");
  if (failed.some((testCase) => NOW_PASSING_MESSAGES.some((message) => testCase.failureMessage?.includes(message)))) {
    return "now-passing";
  }
  if (failed.length > 0) return "failed";
  if (matched.every((testCase) => testCase.status === "skipped" || testCase.status === "todo")) return "skipped";
  return "failing-as-expected";
}

/**
 * Exact match for a literal title. Interpolated titles, and `.each` titles with
 * printf (`%s`, `%i`, `%#`…) or `$name` placeholders, match any text in place of
 * each placeholder.
 */
function matcher(title: TitlePart, each: boolean): (candidate: string) => boolean {
  // Nothing literal to match on, so any result in the same file and describe path matches.
  if (title.expression) return () => true;
  if (!title.dynamic && !each) return (candidate) => candidate === title.text;
  const placeholder = each ? /\$\{…\}|%[sdifjoOc#]|\$[A-Za-z_][\w.]*|\$\d+/g : /\$\{…\}/g;
  let pattern = "";
  let last = 0;
  for (const match of title.text.matchAll(placeholder)) {
    pattern += escape(title.text.slice(last, match.index)) + "[\\s\\S]*?";
    last = match.index + match[0].length;
  }
  pattern += escape(title.text.slice(last));
  const expression = new RegExp(`^${pattern}$`);
  return (candidate) => expression.test(candidate);
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
