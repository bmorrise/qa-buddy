import { useEffect, useMemo, useState } from "react";
import type { KnownBugSnapshot, KnownBugState, KnownBugTest, RepositoryDetail } from "@qa-buddy/shared";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import { Icon, type IconName } from "../components/Icon";
import { Loading } from "../components/Loading";

type Row = KnownBugTest & { appName: string };
type GroupBy = "app" | "ticket" | "file" | "none";
type TicketFilter = "" | "with" | "without";

const stateLabels: Record<KnownBugState, string> = {
  "failing-as-expected": "Bug present",
  "now-passing": "Looks fixed",
  failed: "Failing differently",
  skipped: "Skipped",
  "not-run": "Not run"
};

const stateTones: Record<KnownBugState, string> = {
  "failing-as-expected": "interrupted",
  "now-passing": "passed",
  failed: "failed",
  skipped: "pending",
  "not-run": "pending"
};

const stateHelp: Record<KnownBugState, string> = {
  "failing-as-expected": "The test still fails, so the bug is still there.",
  "now-passing": "The test passed, so the runner failed it: the bug looks fixed. Switch the test to a plain it/test.",
  failed: "The runner failed the test for a reason other than it passing. Check the run's test results.",
  skipped: "The test was skipped in the latest run.",
  "not-run": "No result matched this test. QA Buddy does not run Playwright suites."
};

const groupLabels: Record<GroupBy, string> = { app: "App", ticket: "Ticket", file: "File", none: "No grouping" };
const NO_TICKET = "No ticket";

function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

/** IDV-9 before IDV-10, and tickets before "No ticket". */
function compareTickets(left: string, right: string) {
  if (left === NO_TICKET || right === NO_TICKET) return left === right ? 0 : left === NO_TICKET ? 1 : -1;
  return left.localeCompare(right, undefined, { numeric: true });
}

function groupsOf(rows: Row[], groupBy: GroupBy): Array<{ key: string; rows: Row[] }> {
  if (groupBy === "none") return [{ key: "", rows }];
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const keys =
      groupBy === "app" ? [row.appName] : groupBy === "file" ? [row.filePath] : row.ticketKeys.length ? row.ticketKeys : [NO_TICKET];
    for (const key of keys) groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const compare = groupBy === "ticket" ? compareTickets : (left: string, right: string) => left.localeCompare(right);
  return [...groups.entries()].sort(([left], [right]) => compare(left, right)).map(([key, grouped]) => ({ key, rows: grouped }));
}

function TicketKey({ ticketKey, template }: { ticketKey: string; template: string | null }) {
  if (!template) return <code>{ticketKey}</code>;
  return (
    <a href={template.replaceAll("{key}", encodeURIComponent(ticketKey))} target="_blank" rel="noreferrer">
      <code>{ticketKey}</code>
    </a>
  );
}

function csvCell(value: string | number) {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function toCsv(rows: Row[]) {
  const header = ["App", "Ticket keys", "State", "Test", "Describe", "File", "Line", "Runner", "Comment"];
  const lines = rows.map((row) =>
    [
      row.appName,
      row.ticketKeys.join(" "),
      stateLabels[row.state],
      row.name,
      row.ancestorTitles.join(" > "),
      row.filePath,
      row.line,
      row.runner,
      row.comment ?? ""
    ].map(csvCell).join(",")
  );
  return [header.join(","), ...lines].join("\n");
}

function SummaryCard({ label, value, detail, icon, tone }: { label: string; value: number; detail: string; icon: IconName; tone: string }) {
  return (
    <article className="summary-card">
      <div className="summary-label"><span>{label}</span><span className={`summary-icon ${tone}`}><Icon name={icon} size={17} /></span></div>
      <strong className="summary-value">{value}</strong>
      <span className="summary-detail">{detail}</span>
    </article>
  );
}

export function KnownBugsPage() {
  const { repositoryId = "" } = useParams();
  const [repository, setRepository] = useState<RepositoryDetail | null>(null);
  const [snapshots, setSnapshots] = useState<KnownBugSnapshot[] | null>(null);
  const [error, setError] = useState("");
  const [appName, setAppName] = useState("");
  const [state, setState] = useState<KnownBugState | "">("");
  const [ticket, setTicket] = useState<TicketFilter>("");
  const [search, setSearch] = useState("");
  const [groupBy, setGroupBy] = useState<GroupBy>("app");

  useEffect(() => {
    Promise.all([
      api<{ repository: RepositoryDetail }>(`/api/repositories/${repositoryId}`),
      api<{ snapshots: KnownBugSnapshot[] }>(`/api/repositories/${repositoryId}/known-bugs`)
    ])
      .then(([repositoryResponse, snapshotResponse]) => {
        setRepository(repositoryResponse.repository);
        setSnapshots(snapshotResponse.snapshots);
      })
      .catch((caught: Error) => setError(caught.message));
  }, [repositoryId]);

  const allRows = useMemo<Row[]>(
    () =>
      (snapshots ?? [])
        .flatMap((snapshot) => snapshot.tests.map((test) => ({ ...test, appName: snapshot.appName })))
        .sort((left, right) => left.filePath.localeCompare(right.filePath) || left.line - right.line),
    [snapshots]
  );

  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    return allRows.filter(
      (row) =>
        (!appName || row.appName === appName) &&
        (!state || row.state === state) &&
        (ticket === "" || (ticket === "with") === row.ticketKeys.length > 0) &&
        (!term ||
          [row.name, row.filePath, row.appName, row.comment ?? "", ...row.ancestorTitles, ...row.ticketKeys].some((text) =>
            text.toLowerCase().includes(term)
          ))
    );
  }, [allRows, appName, state, ticket, search]);

  if (error && !repository) return <div className="page"><div className="alert alert-error" role="alert">{error}</div></div>;
  if (!repository || !snapshots) return <Loading label="Loading known bugs…" />;

  const count = (predicate: (row: Row) => boolean) => allRows.filter(predicate).length;
  const stalest = snapshots.reduce<KnownBugSnapshot | null>(
    (oldest, snapshot) => (!oldest || snapshot.capturedAt < oldest.capturedAt ? snapshot : oldest),
    null
  );
  const appCounts = new Map(snapshots.map((snapshot) => [snapshot.appName, snapshot.tests.length]));
  const columnCount = groupBy === "app" ? 5 : 6;

  return (
    <div className="page page-wide">
      <div className="breadcrumbs">
        <Link to="/repositories">Repositories</Link><span>/</span>
        <Link to={`/repositories/${repository.id}`}>{repository.name}</Link><span>/</span><span>Known bugs</span>
      </div>
      <section className="page-heading">
        <div>
          <span className="eyebrow">Expected-failure tests</span>
          <h1>Known bugs</h1>
          <p className="muted">
            Tests written to fail until a bug is fixed: Vitest <code>it.fails</code>, Jest <code>it.failing</code> and
            Playwright <code>test.fail</code>. Runners report them as passed, so run totals count them as passes. Captured
            from the most recent run of each app that used a GitHub ref.
          </p>
        </div>
        <div className="heading-actions">
          <Link to={`/repositories/${repository.id}`} className="button button-secondary">
            <Icon name="settings" size={16} />Back to repository
          </Link>
        </div>
      </section>
      {error && <div className="alert alert-error" role="alert">{error}</div>}

      {snapshots.length === 0 ? (
        <div className="empty-state panel">
          <h2>No known-bug data yet</h2>
          <p>Run this repository against a GitHub branch. Each app's tests are scanned for expected failures as it runs.</p>
        </div>
      ) : (
        <>
          <section className="summary-grid" aria-label="Known bug summary">
            <SummaryCard label="Known-bug tests" value={allRows.length} detail={`Across ${snapshots.filter((snapshot) => snapshot.tests.length > 0).length} apps`} icon="shield" tone="violet" />
            <SummaryCard label="Looks fixed" value={count((row) => row.state === "now-passing")} detail="Passed in the latest run; switch to a plain test" icon="checkCircle" tone="green" />
            <SummaryCard label="No ticket" value={count((row) => row.ticketKeys.length === 0)} detail="No ticket key in the title or comment" icon="search" tone="amber" />
            <SummaryCard label="Not run" value={count((row) => row.state === "not-run")} detail="Playwright, or no matching result" icon="clock" tone="blue" />
          </section>

          <section className="panel">
            <div className="panel-heading">
              <div><span className="eyebrow">{groupBy === "none" ? "By file" : `Grouped by ${groupLabels[groupBy].toLowerCase()}`}</span><h2>Tests</h2></div>
              <div className="panel-heading-meta">
                <span className="muted">{rows.length} of {allRows.length} tests{stalest ? ` · oldest capture ${formatDate(stalest.capturedAt)}` : ""}</span>
                <span className="slice-export" role="group" aria-label="Download the matching tests">
                  <Icon name="download" size={14} />
                  <a href={`data:text/csv;charset=utf-8,${encodeURIComponent(toCsv(rows))}`} download={`known-bugs-${repository.name}.csv`}>CSV</a>
                </span>
              </div>
            </div>
            <div className="gap-filters">
              <label>
                <span>App</span>
                <select value={appName} onChange={(event) => setAppName(event.target.value)}>
                  <option value="">All apps</option>
                  {snapshots.map((snapshot) => (
                    <option key={snapshot.appName} value={snapshot.appName}>{snapshot.appName} ({appCounts.get(snapshot.appName)})</option>
                  ))}
                </select>
              </label>
              <label>
                <span>State</span>
                <select value={state} onChange={(event) => setState(event.target.value as KnownBugState | "")}>
                  <option value="">Any state</option>
                  {(Object.keys(stateLabels) as KnownBugState[]).map((name) => (
                    <option key={name} value={name}>{stateLabels[name]}</option>
                  ))}
                </select>
              </label>
              <label>
                <span>Ticket</span>
                <select value={ticket} onChange={(event) => setTicket(event.target.value as TicketFilter)}>
                  <option value="">Any</option>
                  <option value="with">Has a ticket</option>
                  <option value="without">No ticket</option>
                </select>
              </label>
              <label>
                <span>Group by</span>
                <select value={groupBy} onChange={(event) => setGroupBy(event.target.value as GroupBy)}>
                  {(Object.keys(groupLabels) as GroupBy[]).map((name) => (
                    <option key={name} value={name}>{groupLabels[name]}</option>
                  ))}
                </select>
              </label>
              <label className="gap-search">
                <span>Search</span>
                <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="IDV-500, a title or a path" autoComplete="off" />
              </label>
            </div>

            {rows.length === 0 ? (
              <p className="empty-copy">{allRows.length === 0 ? "No app has known-bug tests." : "No tests match these filters."}</p>
            ) : (
              <div className="table-scroll">
                <table className="coverage-table compact known-bugs-table">
                  <thead>
                    <tr>
                      <th>Test</th><th>Tickets</th><th>State</th>
                      {groupBy !== "app" && <th>App</th>}
                      <th>Location</th><th>Runner</th>
                    </tr>
                  </thead>
                  {groupsOf(rows, groupBy).map((group) => (
                    <tbody key={group.key || "all"}>
                      {groupBy !== "none" && (
                        <tr className="known-bug-group">
                          <th colSpan={columnCount} scope="rowgroup">
                            {groupBy === "file" ? (
                              <code>{group.key}</code>
                            ) : groupBy === "ticket" && group.key !== NO_TICKET ? (
                              <TicketKey ticketKey={group.key} template={repository.ticketUrlTemplate} />
                            ) : (
                              group.key
                            )}
                            <span className="count-badge">{group.rows.length}</span>
                          </th>
                        </tr>
                      )}
                      {group.rows.map((row) => (
                        <tr key={`${row.appName}:${row.filePath}:${row.line}`}>
                          <td>
                            <strong>{row.name}</strong>
                            {row.ancestorTitles.length > 0 && <span className="cell-subtitle">{row.ancestorTitles.join(" › ")}</span>}
                            {row.comment && <span className="known-bug-comment">{row.comment}</span>}
                          </td>
                          <td className="known-bug-keys">
                            {row.ticketKeys.length > 0 ? (
                              row.ticketKeys.map((key) => <TicketKey key={key} ticketKey={key} template={repository.ticketUrlTemplate} />)
                            ) : (
                              <span className="metric-empty">None</span>
                            )}
                          </td>
                          <td>
                            <span className={`status status-${stateTones[row.state]}`} title={stateHelp[row.state]}>{stateLabels[row.state]}</span>
                            {row.parameterized && <span className="cell-subtitle">{row.matchedResults} cases</span>}
                          </td>
                          {groupBy !== "app" && <td>{row.appName}</td>}
                          <td><code className="gap-path">{row.filePath}:{row.line}</code></td>
                          <td>{row.runner}</td>
                        </tr>
                      ))}
                    </tbody>
                  ))}
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
