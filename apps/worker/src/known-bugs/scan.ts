import path from "node:path";
import ts from "typescript";
import type { KnownBugRunner } from "@qa-buddy/shared";
import { listCodeFiles, readSourceText } from "../slices/module-graph.js";

/** A test declared to fail until a bug is fixed, as found in source. */
export interface ExpectedFailureDeclaration {
  /** Repository-relative, forward slashes. */
  filePath: string;
  line: number;
  runner: KnownBugRunner;
  name: TitlePart;
  ancestorTitles: TitlePart[];
  ticketKeys: string[];
  comment: string | null;
  /** Declared with `.each`, so one declaration produces several results. */
  each: boolean;
}

/**
 * A test or describe title. `dynamic` titles contain `${…}` where a template
 * literal interpolates; `expression` titles come from other code (a variable,
 * a call), so `text` is that source code and cannot be matched literally.
 */
export interface TitlePart {
  text: string;
  dynamic: boolean;
  expression?: boolean;
}

const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
/** Cheap pre-filter so only files that could declare an expected failure are parsed. */
const MARKER = /\.(fails|failing|fail)\b/;
const TEST_FUNCTIONS = new Set(["it", "test"]);
const SUITE_FUNCTIONS = new Set(["describe", "suite"]);
const TICKET_KEY = /\b[A-Z][A-Z0-9]+-\d+\b/g;
/** Standards and encodings that look like ticket keys. */
const NOT_TICKET_PREFIXES = new Set(["UTF", "ISO", "SHA", "ES", "HTTP", "TLS", "RFC", "AES", "MD", "UTC", "GMT", "CVE"]);
const MAXIMUM_COMMENT_LENGTH = 500;

/**
 * Finds every expected-failure test in an app's test files: Vitest `it.fails`
 * (including `.each`, `.runIf(…)` and `.concurrent` forms), Jest `it.failing`,
 * and Playwright `test.fail(title, fn)` or a bare `test.fail()` inside a test.
 * `excludedDirectories` are repository-relative directories to leave out, such
 * as nested workspaces that are scanned as apps of their own.
 */
export function scanExpectedFailures(
  repositoryDirectory: string,
  workingDirectory: string,
  excludedDirectories: string[] = []
): ExpectedFailureDeclaration[] {
  const root = path.resolve(repositoryDirectory);
  const excluded = excludedDirectories.map((directory) => `${path.resolve(root, directory)}${path.sep}`);
  const declarations: ExpectedFailureDeclaration[] = [];
  for (const file of listCodeFiles(path.resolve(root, workingDirectory))) {
    if (!TEST_FILE.test(file) || excluded.some((directory) => file.startsWith(directory))) continue;
    const text = readSourceText(file);
    if (!MARKER.test(text)) continue;
    const filePath = path.relative(root, file).replaceAll("\\", "/");
    declarations.push(...scanSource(filePath, text));
  }
  return declarations;
}

/** Scans one file's source text. Exported for tests. */
export function scanSource(filePath: string, text: string): ExpectedFailureDeclaration[] {
  const source = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, scriptKind(filePath));
  const found = new Map<ts.CallExpression, ExpectedFailureDeclaration>();

  const record = (call: ts.CallExpression, runner: KnownBugRunner, each: boolean) => {
    const [title] = call.arguments;
    if (found.has(call) || !title) return;
    const name = titleOf(title, source);
    const comment = leadingComment(call, source);
    found.set(call, {
      filePath,
      line: source.getLineAndCharacterOfPosition(call.getStart(source)).line + 1,
      runner,
      name,
      ancestorTitles: suiteTitles(call, source),
      ticketKeys: ticketKeys(`${name.text}\n${comment ?? ""}`),
      comment,
      each
    });
  };

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const chain = chainOf(node.expression);
      // `it.fails.each(table)` is the table call; the declaration is the call it returns.
      const isTableCall = ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "each";
      if (chain && TEST_FUNCTIONS.has(chain.base) && !isTableCall && !chain.names.includes("describe")) {
        const each = chain.names.includes("each");
        if (chain.names.includes("fails")) record(node, "vitest", each);
        else if (chain.names.includes("failing")) record(node, "jest", each);
        else if (chain.base === "test" && chain.names.length === 1 && chain.names[0] === "fail") {
          if (node.arguments.some(isFunction)) record(node, "playwright", false);
          else {
            // `test.fail()` inside a test body marks the enclosing test.
            const enclosing = enclosingTest(node);
            if (enclosing) record(enclosing, "playwright", false);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  return [...found.values()].sort((left, right) => left.line - right.line);
}

function scriptKind(filePath: string): ts.ScriptKind {
  if (/\.[jt]sx$/.test(filePath)) return ts.ScriptKind.TSX;
  if (/\.[cm]?js$/.test(filePath)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

/** `it.runIf(x).fails.each(t)` → base `it`, names `[runIf, fails, each]`. */
function chainOf(expression: ts.Expression): { base: string; names: string[] } | null {
  const names: string[] = [];
  let current: ts.Expression = expression;
  for (;;) {
    if (ts.isPropertyAccessExpression(current)) {
      names.unshift(current.name.text);
      current = current.expression;
    } else if (ts.isCallExpression(current)) {
      current = current.expression;
    } else if (ts.isIdentifier(current)) {
      return { base: current.text, names };
    } else {
      return null;
    }
  }
}

function isFunction(node: ts.Node): boolean {
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}

function titleOf(node: ts.Expression, source: ts.SourceFile): TitlePart {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return { text: node.text, dynamic: false };
  if (ts.isTemplateExpression(node)) {
    return {
      text: node.head.text + node.templateSpans.map((span) => `\${…}${span.literal.text}`).join(""),
      dynamic: true
    };
  }
  return { text: node.getText(source), dynamic: true, expression: true };
}

/** The test or suite call whose callback contains `node`. */
function enclosingCall(node: ts.Node, accept: (chain: { base: string; names: string[] }) => boolean): ts.CallExpression[] {
  const calls: ts.CallExpression[] = [];
  let child: ts.Node = node;
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (ts.isCallExpression(current) && current.arguments.some((argument) => argument === child)) {
      const chain = chainOf(current.expression);
      if (chain && accept(chain)) calls.push(current);
    }
    child = current;
    current = current.parent;
  }
  return calls;
}

function enclosingTest(node: ts.Node): ts.CallExpression | undefined {
  return enclosingCall(node, (chain) => TEST_FUNCTIONS.has(chain.base) && !chain.names.includes("describe"))[0];
}

function isSuite(chain: { base: string; names: string[] }): boolean {
  return SUITE_FUNCTIONS.has(chain.base) || (chain.base === "test" && chain.names[0] === "describe");
}

function suiteTitles(call: ts.CallExpression, source: ts.SourceFile): TitlePart[] {
  return enclosingCall(call, isSuite)
    .flatMap((suite) => (suite.arguments[0] ? [titleOf(suite.arguments[0], source)] : []))
    .reverse();
}

function leadingComment(call: ts.CallExpression, source: ts.SourceFile): string | null {
  let statement: ts.Node = call;
  while (statement.parent && !ts.isExpressionStatement(statement) && !ts.isSourceFile(statement.parent)) {
    statement = statement.parent;
  }
  const ranges = ts.getLeadingCommentRanges(source.text, statement.pos) ?? [];
  if (ranges.length === 0) return null;
  const text = ranges
    .map((range) => source.text.slice(range.pos, range.end))
    .map((comment) =>
      comment
        .replace(/^\/\*+|\*+\/$/g, "")
        .split("\n")
        .map((line) => line.replace(/^\s*(\/\/+|\*)?\s?/, "").trimEnd())
        .join("\n")
    )
    .join("\n")
    .trim();
  if (!text) return null;
  return text.length > MAXIMUM_COMMENT_LENGTH ? `${text.slice(0, MAXIMUM_COMMENT_LENGTH)}…` : text;
}

function ticketKeys(text: string): string[] {
  const keys = new Set<string>();
  for (const match of text.matchAll(TICKET_KEY)) {
    const prefix = match[0].slice(0, match[0].lastIndexOf("-"));
    if (!NOT_TICKET_PREFIXES.has(prefix)) keys.add(match[0]);
  }
  return [...keys];
}
