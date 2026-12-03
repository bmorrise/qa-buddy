import type { KnownBugTest, TestResults } from "@qa-buddy/shared";
import { matchKnownBugs } from "./match.js";
import { scanExpectedFailures } from "./scan.js";

/**
 * The app's known-bug tests and their state in this run. Other apps' working
 * directories nested inside this one (an app's Playwright package, say) are
 * left to those apps so no test is listed twice.
 */
export function findKnownBugs(
  repositoryDirectory: string,
  workingDirectory: string,
  appDirectories: string[],
  results: TestResults | null
): KnownBugTest[] {
  const prefix = workingDirectory === "." || workingDirectory === "" ? "" : `${workingDirectory}/`;
  const nested = appDirectories.filter((directory) => directory !== workingDirectory && directory.startsWith(prefix));
  return matchKnownBugs(scanExpectedFailures(repositoryDirectory, workingDirectory, nested), results);
}
