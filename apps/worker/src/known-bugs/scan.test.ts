import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { write } from "../slices/test-fixture.js";
import { scanExpectedFailures, scanSource } from "./scan.js";

describe("scanSource", () => {
  it("finds Vitest it.fails in each form, with its describe path and line", () => {
    const found = scanSource(
      "apps/web/src/modal.test.tsx",
      [
        "describe('Modal', () => {",
        "  describe('dates', () => {",
        "    it.fails('saves the picked day (IDV-500)', () => {});",
        "    it.runIf(isMainThread).fails('saves east of UTC (IDV-501)', async () => {});",
        "    test.concurrent.fails('in parallel', () => {});",
        "    it.fails.each([1, 2])('rejects %i', (n) => {});",
        "  });",
        "});",
        "it('passes normally', () => {});",
        "it.skip('is skipped', () => {});"
      ].join("\n")
    );

    expect(found.map(({ line, runner, name, ancestorTitles, each }) => ({ line, runner, name: name.text, ancestors: ancestorTitles.map((t) => t.text), each }))).toEqual([
      { line: 3, runner: "vitest", name: "saves the picked day (IDV-500)", ancestors: ["Modal", "dates"], each: false },
      { line: 4, runner: "vitest", name: "saves east of UTC (IDV-501)", ancestors: ["Modal", "dates"], each: false },
      { line: 5, runner: "vitest", name: "in parallel", ancestors: ["Modal", "dates"], each: false },
      { line: 6, runner: "vitest", name: "rejects %i", ancestors: ["Modal", "dates"], each: true }
    ]);
  });

  it("finds Jest it.failing and both Playwright test.fail forms", () => {
    const found = scanSource(
      "apps/web/src/mixed.spec.ts",
      [
        "it.failing('keeps the filter (RVS-12)', () => {});",
        "test.describe('Inventory', () => {",
        "  test.fail('surfaces an error', async ({ page }) => {});",
        "  test('shows a banner', async ({ page }) => {",
        "    test.fail();",
        "  });",
        "});"
      ].join("\n")
    );

    expect(found.map(({ line, runner, name, ancestorTitles }) => [line, runner, name.text, ancestorTitles.map((t) => t.text)])).toEqual([
      [1, "jest", "keeps the filter (RVS-12)", []],
      [3, "playwright", "surfaces an error", ["Inventory"]],
      [4, "playwright", "shows a banner", ["Inventory"]]
    ]);
  });

  it("reads ticket keys from the title and the comment above, ignoring look-alikes", () => {
    const [found] = scanSource(
      "apps/web/src/upload.test.ts",
      [
        "// Upload stays disabled after a failure (IDV-505); see also CLOUD-2566.",
        "// Files are sent as UTF-8 with SHA-256 checksums.",
        "it.fails('retries straight away (IDV-485)', () => {});"
      ].join("\n")
    );

    expect(found?.ticketKeys).toEqual(["IDV-485", "IDV-505", "CLOUD-2566"]);
    expect(found?.comment).toBe(
      "Upload stays disabled after a failure (IDV-505); see also CLOUD-2566.\nFiles are sent as UTF-8 with SHA-256 checksums."
    );
  });

  it("leaves the comment empty and the keys empty when there are none", () => {
    const [found] = scanSource("a.test.ts", "it.fails('keeps the camera (IDV-BUG-TBD)', () => {});");

    expect(found?.ticketKeys).toEqual([]);
    expect(found?.comment).toBeNull();
  });

  it("marks interpolated and computed titles", () => {
    const found = scanSource(
      "a.test.ts",
      ["it.fails(`shows ${count} rows`, () => {});", "it.fails(titles.saved, () => {});"].join("\n")
    );

    expect(found.map((declaration) => declaration.name)).toEqual([
      { text: "shows ${…} rows", dynamic: true },
      { text: "titles.saved", dynamic: true, expression: true }
    ]);
  });

  it("ignores names that only look like markers", () => {
    expect(
      scanSource(
        "a.test.ts",
        ["expect(result.fails).toBe(1);", "it('handles fail states', () => { request.fail(); });", "describe.fails?.('x', () => {});"].join("\n")
      )
    ).toEqual([]);
  });
});

describe("scanExpectedFailures", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "qa-buddy-known-bugs-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("scans the app's test files and skips dependencies, non-test files and excluded directories", () => {
    write(root, "apps/web/src/a.test.ts", "it.fails('a', () => {});");
    write(root, "apps/web/src/b.spec.tsx", "it.failing('b', () => {});");
    write(root, "apps/web/src/helpers.ts", "it.fails('not a test file', () => {});");
    write(root, "apps/web/node_modules/lib/c.test.ts", "it.fails('dependency', () => {});");
    write(root, "apps/web/test/e2e/d.spec.ts", "test.fail('own workspace', async () => {});");
    write(root, "apps/api/src/e.test.ts", "it.fails('another app', () => {});");

    const found = scanExpectedFailures(root, "apps/web", ["apps/web/test/e2e"]);

    expect(found.map((declaration) => [declaration.filePath, declaration.name.text])).toEqual([
      ["apps/web/src/a.test.ts", "a"],
      ["apps/web/src/b.spec.tsx", "b"]
    ]);
  });
});
