import type { TestCaseResult, TestCaseStatus, TestResults } from "@qa-buddy/shared";
import { describe, expect, it } from "vitest";
import { matchKnownBugs } from "./match.js";
import type { ExpectedFailureDeclaration } from "./scan.js";

const file = "apps/web/src/modal.test.tsx";

function declaration(name: string, overrides: Partial<ExpectedFailureDeclaration> = {}): ExpectedFailureDeclaration {
  return {
    filePath: file,
    line: 10,
    runner: "vitest",
    name: { text: name, dynamic: false },
    ancestorTitles: [{ text: "Modal", dynamic: false }],
    ticketKeys: ["IDV-500"],
    comment: null,
    each: false,
    ...overrides
  };
}

function result(name: string, status: TestCaseStatus, overrides: Partial<TestCaseResult> = {}): TestCaseResult {
  return {
    name,
    fullName: `Modal ${name}`,
    ancestorTitles: ["Modal"],
    filePath: file,
    status,
    durationMs: 1,
    failureMessage: null,
    ...overrides
  };
}

function results(testCases: TestCaseResult[]): TestResults {
  return { total: testCases.length, passed: 0, failed: 0, skipped: 0, todo: 0, testCases };
}

const stateOf = (declarations: ExpectedFailureDeclaration[], testCases: TestCaseResult[]) =>
  matchKnownBugs(declarations, results(testCases)).map((test) => [test.name, test.state, test.matchedResults]);

describe("matchKnownBugs", () => {
  it("reports a known-bug test the runner passed as still failing as expected", () => {
    const [test] = matchKnownBugs([declaration("saves the day")], results([result("saves the day", "passed")]));

    expect(test).toEqual({
      filePath: file,
      line: 10,
      runner: "vitest",
      name: "saves the day",
      ancestorTitles: ["Modal"],
      ticketKeys: ["IDV-500"],
      comment: null,
      parameterized: false,
      state: "failing-as-expected",
      matchedResults: 1
    });
  });

  it("recognises each runner's message for a test that now passes", () => {
    expect(
      stateOf(
        [declaration("vitest fixed"), declaration("jest fixed", { runner: "jest" }), declaration("broken differently")],
        [
          result("vitest fixed", "failed", { failureMessage: "Error: Expect test to fail" }),
          result("jest fixed", "failed", {
            failureMessage: "Error: Failing test passed even though it was supposed to fail. Remove `.failing` to remove error."
          }),
          result("broken differently", "failed", { failureMessage: "Error: Test timed out in 5000ms." })
        ]
      )
    ).toEqual([
      ["vitest fixed", "now-passing", 1],
      ["jest fixed", "now-passing", 1],
      ["broken differently", "failed", 1]
    ]);
  });

  it("reports skipped tests, and tests with no result as not run", () => {
    expect(
      stateOf(
        [declaration("skipped by runIf"), declaration("in another describe"), declaration("in another file", { filePath: "other.test.ts" })],
        [
          result("skipped by runIf", "skipped"),
          result("in another describe", "passed", { ancestorTitles: ["Other"] }),
          result("in another file", "passed")
        ]
      )
    ).toEqual([
      ["skipped by runIf", "skipped", 1],
      ["in another describe", "not-run", 0],
      ["in another file", "not-run", 0]
    ]);
  });

  it("marks every test not run when the app produced no report", () => {
    expect(matchKnownBugs([declaration("anything")], null).map((test) => test.state)).toEqual(["not-run"]);
  });

  it("matches every row of a .each test and reports now-passing if any row passes", () => {
    const each = declaration("rejects %i for $name", { each: true });

    expect(
      stateOf([each], [result("rejects 1 for alpha", "passed"), result("rejects 2 for beta", "passed"), result("accepts 3", "passed")])
    ).toEqual([["rejects %i for $name", "failing-as-expected", 2]]);
    expect(
      stateOf([each], [result("rejects 1 for alpha", "passed"), result("rejects 2 for beta", "failed", { failureMessage: "Expect test to fail" })])
    ).toEqual([["rejects %i for $name", "now-passing", 2]]);
  });

  it("matches interpolated titles by their literal parts and computed titles by describe path", () => {
    const [interpolated, computed] = matchKnownBugs(
      [
        declaration("shows ${…} rows (max.)", { name: { text: "shows ${…} rows (max.)", dynamic: true } }),
        declaration("titles.saved", { name: { text: "titles.saved", dynamic: true, expression: true } })
      ],
      // The literal parts are escaped, so "(max.)" does not match "max!".
      results([result("shows 12 rows (max.)", "passed"), result("shows all rows (max.)", "passed"), result("shows 3 rows max!", "passed")])
    );

    expect([interpolated?.matchedResults, interpolated?.parameterized]).toEqual([2, true]);
    expect(computed?.matchedResults).toBe(3);
  });

  it("keeps literal titles exact, even when they contain placeholder-like text", () => {
    expect(stateOf([declaration("costs 100%s")], [result("costs 100%s", "passed"), result("costs 100x", "passed")])).toEqual([
      ["costs 100%s", "failing-as-expected", 1]
    ]);
  });
});
