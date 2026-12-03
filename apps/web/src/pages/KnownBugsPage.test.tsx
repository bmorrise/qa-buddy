// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { KnownBugSnapshot, KnownBugTest } from "@qa-buddy/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { KnownBugsPage } from "./KnownBugsPage";

const repositoryId = "repository-1";

function knownBug(name: string, overrides: Partial<KnownBugTest> = {}): KnownBugTest {
  return {
    filePath: "apps/vision/src/modal.test.tsx",
    line: 10,
    runner: "vitest",
    name,
    ancestorTitles: ["Modal"],
    ticketKeys: [],
    comment: null,
    parameterized: false,
    state: "failing-as-expected",
    matchedResults: 1,
    ...overrides
  };
}

function snapshot(appName: string, tests: KnownBugTest[]): KnownBugSnapshot {
  return { repositoryId, appName, runId: "run-1", resolvedSha: "abc", capturedAt: "2026-12-01T12:00:00.000Z", tests };
}

const defaultSnapshots = [
  snapshot("vision", [
    knownBug("saves the picked day", { ticketKeys: ["IDV-500"], line: 30 }),
    knownBug("retries failed files", { ticketKeys: ["IDV-505"], state: "now-passing", line: 20, comment: "Upload stays disabled." }),
    knownBug("surfaces a fetch error", { runner: "playwright", state: "not-run", filePath: "apps/vision/test/e2e/inventory.spec.ts" })
  ]),
  snapshot("inspect", [
    knownBug("keeps the filter", { filePath: "apps/inspect/src/filter.test.ts", ticketKeys: ["IDV-500", "IDI-9"] })
  ]),
  snapshot("console", [])
];

function renderPage(snapshots: KnownBugSnapshot[] = defaultSnapshots, ticketUrlTemplate: string | null = null) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const body = String(input).endsWith("/known-bugs")
        ? { snapshots }
        : { repository: { id: repositoryId, name: "Platform", runs: [], selectableApps: [], ticketUrlTemplate } };
      return { ok: true, status: 200, json: async () => body } as Response;
    })
  );
  render(
    <MemoryRouter initialEntries={[`/repositories/${repositoryId}/known-bugs`]}>
      <Routes>
        <Route path="/repositories/:repositoryId/known-bugs" element={<KnownBugsPage />} />
      </Routes>
    </MemoryRouter>
  );
  return userEvent.setup();
}

const groupHeadings = () => screen.getAllByRole("rowheader").map((cell) => cell.textContent);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("known bugs page", () => {
  it("summarises the known-bug tests and groups them by app, each in file order", async () => {
    renderPage();
    await screen.findByText("saves the picked day");

    const summary = within(screen.getByRole("region", { name: "Known bug summary" }));
    expect(summary.getByText("Known-bug tests").closest("article")?.textContent).toContain("4Across 2 apps");
    expect(summary.getByText("Looks fixed").closest("article")?.textContent).toContain("1");
    expect(summary.getByText("No ticket").closest("article")?.textContent).toContain("1");
    expect(summary.getByText("Not run").closest("article")?.textContent).toContain("1");

    expect(groupHeadings()).toEqual(["inspect1", "vision3"]);
    const rows = screen.getAllByRole("row").map((row) => row.textContent ?? "");
    const vision = rows.slice(rows.findIndex((text) => text === "vision3") + 1);
    expect(vision.map((text) => text.split("Modal")[0])).toEqual(["retries failed files", "saves the picked day", "surfaces a fetch error"]);
    expect(screen.getByText("Upload stays disabled.")).toBeTruthy();
    expect(screen.getByText("Looks fixed", { selector: ".status" }).getAttribute("title")).toMatch(/Switch the test to a plain/);
  });

  it("lists a test under each of its tickets, tickets in number order and untracked tests last", async () => {
    const user = renderPage();
    await screen.findByText("saves the picked day");

    await user.selectOptions(screen.getByLabelText("Group by"), "ticket");

    expect(groupHeadings()).toEqual(["IDI-91", "IDV-5002", "IDV-5051", "No ticket1"]);
  });

  it("filters by state, ticket presence and search text", async () => {
    const user = renderPage();
    await screen.findByText("saves the picked day");

    await user.selectOptions(screen.getByLabelText("State"), "now-passing");
    expect(screen.getByText("1 of 4 tests", { exact: false })).toBeTruthy();
    expect(screen.queryByText("saves the picked day")).toBeNull();

    await user.selectOptions(screen.getByLabelText("State"), "");
    await user.selectOptions(screen.getByLabelText("Ticket"), "without");
    expect(screen.getByText("surfaces a fetch error")).toBeTruthy();
    expect(screen.queryByText("retries failed files")).toBeNull();

    await user.selectOptions(screen.getByLabelText("Ticket"), "");
    await user.type(screen.getByLabelText("Search"), "idi-9");
    expect(screen.getByText("keeps the filter")).toBeTruthy();
    expect(screen.queryByText("saves the picked day")).toBeNull();
  });

  it("links ticket keys when the repository has a ticket link, and shows plain keys otherwise", async () => {
    const user = renderPage(defaultSnapshots, "https://example.atlassian.net/browse/{key}");
    await screen.findByText("saves the picked day");

    expect(screen.getAllByRole("link", { name: "IDV-505" }).map((link) => link.getAttribute("href"))).toEqual([
      "https://example.atlassian.net/browse/IDV-505"
    ]);
    await user.selectOptions(screen.getByLabelText("Group by"), "ticket");
    expect(within(screen.getAllByRole("rowheader")[0]!).getByRole("link", { name: "IDI-9" }).getAttribute("href")).toBe(
      "https://example.atlassian.net/browse/IDI-9"
    );
    expect(within(screen.getAllByRole("rowheader")[3]!).queryByRole("link")).toBeNull();

    cleanup();
    renderPage();
    await screen.findByText("saves the picked day");
    expect(screen.queryByRole("link", { name: "IDV-505" })).toBeNull();
    expect(screen.getByText("IDV-505")).toBeTruthy();
  });

  it("downloads the filtered tests as CSV", async () => {
    const user = renderPage();
    await screen.findByText("saves the picked day");
    await user.selectOptions(screen.getByLabelText("App"), "inspect");

    const href = screen.getByRole("link", { name: "CSV" }).getAttribute("href") ?? "";
    const csv = decodeURIComponent(href.slice(href.indexOf(",") + 1));

    expect(csv.split("\n")).toEqual([
      "App,Ticket keys,State,Test,Describe,File,Line,Runner,Comment",
      "inspect,IDV-500 IDI-9,Bug present,keeps the filter,Modal,apps/inspect/src/filter.test.ts,10,vitest,"
    ]);
  });

  it("explains how to populate the view before any run has been scanned", async () => {
    renderPage([]);
    expect(await screen.findByText("No known-bug data yet")).toBeTruthy();
  });
});
