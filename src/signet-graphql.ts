/**
 * Strict GraphQL AST inspection and Worker-side node-ID resolution for Signet.
 *
 * Security invariants:
 * - Zero regex shortcuts for repo extraction; real lexer + recursive-descent parser.
 * - Decoy variables (e.g. variables.owner / variables.name not bound to an AST field) are ignored.
 * - Aliases, fragment spreads, inline fragments, and arbitrary variable names are resolved.
 * - Every root field in the selected operation must pass; one off-list field denies the request.
 * - Mutations & node()/nodes() queries require Worker-side node-ID resolution to nameWithOwner
 *   (fail-closed when unresolved or off-allowlist).
 */

export interface GqlValueLiteral {
  kind: "string" | "number" | "boolean" | "null" | "enum";
  value: unknown;
}
export interface GqlValueVar {
  kind: "var";
  name: string;
}
export interface GqlValueList {
  kind: "list";
  items: GqlValue[];
}
export interface GqlValueObject {
  kind: "object";
  fields: Record<string, GqlValue>;
}
export type GqlValue = GqlValueLiteral | GqlValueVar | GqlValueList | GqlValueObject;

export interface GqlFieldNode {
  kind: "field";
  alias: string | null;
  name: string;
  args: Record<string, GqlValue>;
  selections: GqlSelection[];
}

export interface GqlFragmentSpreadNode {
  kind: "spread";
  name: string;
}

export interface GqlInlineFragmentNode {
  kind: "inline";
  typeCondition: string | null;
  selections: GqlSelection[];
}

export type GqlSelection = GqlFieldNode | GqlFragmentSpreadNode | GqlInlineFragmentNode;

export interface GqlOperationNode {
  kind: "operation";
  opType: "query" | "mutation" | "subscription";
  name: string | null;
  varDefaults: Record<string, unknown>;
  selections: GqlSelection[];
}

export interface GqlFragmentDefNode {
  kind: "fragment";
  name: string;
  typeCondition: string;
  selections: GqlSelection[];
}

export interface GqlDocument {
  operations: GqlOperationNode[];
  fragments: Map<string, GqlFragmentDefNode>;
}

interface Token {
  kind: "name" | "string" | "number" | "punct" | "eof";
  value: string;
}

function tokenizeGraphql(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i]!;
    // Whitespace, BOM, or insignificant comma
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "," || ch === "\ufeff") {
      i++;
      continue;
    }
    // Line comment
    if (ch === "#") {
      while (i < len && source[i] !== "\n" && source[i] !== "\r") i++;
      continue;
    }
    // Spread operator
    if (ch === "." && source[i + 1] === "." && source[i + 2] === ".") {
      tokens.push({ kind: "punct", value: "..." });
      i += 3;
      continue;
    }
    // Single-char punctuators
    if ("!$&():=@[]{|}".includes(ch)) {
      tokens.push({ kind: "punct", value: ch });
      i++;
      continue;
    }
    // Block string """..."""
    if (ch === '"' && source[i + 1] === '"' && source[i + 2] === '"') {
      i += 3;
      let val = "";
      let closed = false;
      while (i < len) {
        if (source[i] === "\\" && source[i + 1] === '"' && source[i + 2] === '"' && source[i + 3] === '"') {
          val += '"""';
          i += 4;
          continue;
        }
        if (source[i] === '"' && source[i + 1] === '"' && source[i + 2] === '"') {
          i += 3;
          closed = true;
          break;
        }
        val += source[i]!;
        i++;
      }
      if (!closed) throw new Error("Unterminated GraphQL block string.");
      tokens.push({ kind: "string", value: val });
      continue;
    }
    // Single-line string "..."
    if (ch === '"') {
      i++;
      let val = "";
      let closed = false;
      while (i < len) {
        const c = source[i]!;
        if (c === "\n" || c === "\r") throw new Error("Unterminated GraphQL string.");
        if (c === '"') {
          i++;
          closed = true;
          break;
        }
        if (c === "\\") {
          i++;
          const esc = source[i];
          if (esc === undefined) throw new Error("Unterminated escape in GraphQL string.");
          if (esc === '"') val += '"';
          else if (esc === "\\") val += "\\";
          else if (esc === "/") val += "/";
          else if (esc === "b") val += "\b";
          else if (esc === "f") val += "\f";
          else if (esc === "n") val += "\n";
          else if (esc === "r") val += "\r";
          else if (esc === "t") val += "\t";
          else if (esc === "u") {
            const hex = source.slice(i + 1, i + 5);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Error("Invalid unicode escape in GraphQL string.");
            val += String.fromCharCode(parseInt(hex, 16));
            i += 4;
          } else {
            val += esc;
          }
          i++;
          continue;
        }
        val += c;
        i++;
      }
      if (!closed) throw new Error("Unterminated GraphQL string.");
      tokens.push({ kind: "string", value: val });
      continue;
    }
    // Numbers
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const start = i;
      if (ch === "-") i++;
      while (i < len && source[i]! >= "0" && source[i]! <= "9") i++;
      if (i < len && source[i] === ".") {
        i++;
        while (i < len && source[i]! >= "0" && source[i]! <= "9") i++;
      }
      if (i < len && (source[i] === "e" || source[i] === "E")) {
        i++;
        if (i < len && (source[i] === "+" || source[i] === "-")) i++;
        while (i < len && source[i]! >= "0" && source[i]! <= "9") i++;
      }
      tokens.push({ kind: "number", value: source.slice(start, i) });
      continue;
    }
    // Names
    if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_") {
      const start = i;
      i++;
      while (i < len) {
        const c = source[i]!;
        if ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c === "_") {
          i++;
        } else {
          break;
        }
      }
      tokens.push({ kind: "name", value: source.slice(start, i) });
      continue;
    }
    throw new Error(`Unexpected character '${ch}' in GraphQL document.`);
  }

  tokens.push({ kind: "eof", value: "" });
  return tokens;
}

export function parseGraphqlDocument(source: string): GqlDocument {
  const tokens = tokenizeGraphql(source);
  let pos = 0;

  const peek = (): Token => tokens[pos]!;
  const next = (): Token => tokens[pos++]!;
  const expectPunct = (v: string): void => {
    const t = next();
    if (t.kind !== "punct" || t.value !== v) {
      throw new Error(`Expected '${v}', got '${t.value || t.kind}'.`);
    }
  };
  const expectName = (): string => {
    const t = next();
    if (t.kind !== "name") throw new Error(`Expected name, got '${t.value || t.kind}'.`);
    return t.value;
  };

  function parseValue(depth = 0): GqlValue {
    if (depth > 32) throw new Error("GraphQL value nesting too deep.");
    const t = peek();
    if (t.kind === "punct" && t.value === "$") {
      next();
      return { kind: "var", name: expectName() };
    }
    if (t.kind === "string") {
      next();
      return { kind: "string", value: t.value };
    }
    if (t.kind === "number") {
      next();
      return { kind: "number", value: Number(t.value) };
    }
    if (t.kind === "name") {
      next();
      if (t.value === "true") return { kind: "boolean", value: true };
      if (t.value === "false") return { kind: "boolean", value: false };
      if (t.value === "null") return { kind: "null", value: null };
      return { kind: "enum", value: t.value };
    }
    if (t.kind === "punct" && t.value === "[") {
      next();
      const items: GqlValue[] = [];
      while (!(peek().kind === "punct" && peek().value === "]")) {
        if (peek().kind === "eof") throw new Error("Unterminated list value.");
        items.push(parseValue(depth + 1));
      }
      next();
      return { kind: "list", items };
    }
    if (t.kind === "punct" && t.value === "{") {
      next();
      const fields: Record<string, GqlValue> = {};
      while (!(peek().kind === "punct" && peek().value === "}")) {
        if (peek().kind === "eof") throw new Error("Unterminated object value.");
        const key = expectName();
        expectPunct(":");
        if (Object.hasOwn(fields, key)) throw new Error(`Duplicate field '${key}'.`);
        fields[key] = parseValue(depth + 1);
      }
      next();
      return { kind: "object", fields };
    }
    throw new Error(`Unexpected token '${t.value || t.kind}' in GraphQL value.`);
  }

  function parseArguments(): Record<string, GqlValue> {
    const args: Record<string, GqlValue> = {};
    if (peek().kind !== "punct" || peek().value !== "(") return args;
    next();
    while (!(peek().kind === "punct" && peek().value === ")")) {
      if (peek().kind === "eof") throw new Error("Unterminated argument list.");
      const argName = expectName();
      expectPunct(":");
      if (Object.hasOwn(args, argName)) throw new Error(`Duplicate argument '${argName}'.`);
      args[argName] = parseValue();
    }
    next();
    return args;
  }

  function skipDirectives(): void {
    while (peek().kind === "punct" && peek().value === "@") {
      next();
      expectName();
      if (peek().kind === "punct" && peek().value === "(") {
        parseArguments();
      }
    }
  }

  function skipTypeRef(): void {
    if (peek().kind === "punct" && peek().value === "[") {
      next();
      skipTypeRef();
      expectPunct("]");
    } else {
      expectName();
    }
    if (peek().kind === "punct" && peek().value === "!") {
      next();
    }
  }

  function parseVarDefinitions(): Record<string, unknown> {
    const defaults: Record<string, unknown> = {};
    const seen = new Set<string>();
    if (peek().kind !== "punct" || peek().value !== "(") return defaults;
    next();
    while (!(peek().kind === "punct" && peek().value === ")")) {
      if (peek().kind === "eof") throw new Error("Unterminated variable definitions.");
      expectPunct("$");
      const varName = expectName();
      if (seen.has(varName)) throw new Error(`Duplicate variable '$${varName}'.`);
      seen.add(varName);
      expectPunct(":");
      skipTypeRef();
      if (peek().kind === "punct" && peek().value === "=") {
        next();
        const defVal = parseValue();
        defaults[varName] = resolveGqlValue(defVal, {}, {});
      }
      skipDirectives();
    }
    next();
    return defaults;
  }

  function parseSelectionSet(depth = 0): GqlSelection[] {
    if (depth > 32) throw new Error("GraphQL selection set nesting too deep.");
    expectPunct("{");
    const selections: GqlSelection[] = [];
    while (!(peek().kind === "punct" && peek().value === "}")) {
      if (peek().kind === "eof") throw new Error("Unterminated selection set.");
      if (peek().kind === "punct" && peek().value === "...") {
        next();
        if (peek().kind === "name" && peek().value !== "on") {
          const fragName = expectName();
          skipDirectives();
          selections.push({ kind: "spread", name: fragName });
        } else {
          let typeCondition: string | null = null;
          if (peek().kind === "name" && peek().value === "on") {
            next();
            typeCondition = expectName();
          }
          skipDirectives();
          const sub = parseSelectionSet(depth + 1);
          selections.push({ kind: "inline", typeCondition, selections: sub });
        }
        continue;
      }
      const first = expectName();
      let alias: string | null = null;
      let name = first;
      if (peek().kind === "punct" && peek().value === ":") {
        next();
        alias = first;
        name = expectName();
      }
      const args = parseArguments();
      skipDirectives();
      const sub = peek().kind === "punct" && peek().value === "{" ? parseSelectionSet(depth + 1) : [];
      selections.push({ kind: "field", alias, name, args, selections: sub });
    }
    next();
    return selections;
  }

  const operations: GqlOperationNode[] = [];
  const fragments = new Map<string, GqlFragmentDefNode>();

  while (peek().kind !== "eof") {
    const t = peek();
    if (t.kind === "punct" && t.value === "{") {
      operations.push({
        kind: "operation",
        opType: "query",
        name: null,
        varDefaults: {},
        selections: parseSelectionSet(),
      });
      continue;
    }
    if (t.kind === "name" && (t.value === "query" || t.value === "mutation" || t.value === "subscription")) {
      const opType = next().value as "query" | "mutation" | "subscription";
      const name = peek().kind === "name" ? next().value : null;
      const varDefaults = parseVarDefinitions();
      skipDirectives();
      const selections = parseSelectionSet();
      operations.push({ kind: "operation", opType, name, varDefaults, selections });
      continue;
    }
    if (t.kind === "name" && t.value === "fragment") {
      next();
      const fragName = expectName();
      if (fragments.has(fragName)) throw new Error(`Duplicate fragment '${fragName}'.`);
      const onKw = expectName();
      if (onKw !== "on") throw new Error("Expected 'on' in fragment definition.");
      const typeCondition = expectName();
      skipDirectives();
      const selections = parseSelectionSet();
      fragments.set(fragName, { kind: "fragment", name: fragName, typeCondition, selections });
      continue;
    }
    throw new Error(`Unexpected top-level token '${t.value || t.kind}' in GraphQL document.`);
  }

  if (new Set(operations.map((operation) => operation.name)).size !== operations.length) throw new Error("Duplicate operation name.");
  return { operations, fragments };
}

export function resolveGqlValue(
  node: GqlValue | undefined,
  variables: Record<string, unknown>,
  varDefaults: Record<string, unknown>,
): unknown {
  if (!node) return undefined;
  if (node.kind === "var") {
    if (Object.prototype.hasOwnProperty.call(variables, node.name) && variables[node.name] !== undefined) {
      return variables[node.name];
    }
    return varDefaults[node.name];
  }
  if (node.kind === "list") {
    return node.items.map((item) => resolveGqlValue(item, variables, varDefaults));
  }
  if (node.kind === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node.fields)) {
      out[k] = resolveGqlValue(v, variables, varDefaults);
    }
    return out;
  }
  return node.value;
}

export function expandSelectionFields(
  selections: readonly GqlSelection[],
  fragments: ReadonlyMap<string, GqlFragmentDefNode>,
  visited = new Set<string>(),
): { fields: GqlFieldNode[]; missingFragments: string[] } {
  const fields: GqlFieldNode[] = [];
  const missingFragments: string[] = [];

  for (const sel of selections) {
    if (sel.kind === "field") {
      fields.push(sel);
    } else if (sel.kind === "inline") {
      const sub = expandSelectionFields(sel.selections, fragments, visited);
      fields.push(...sub.fields);
      missingFragments.push(...sub.missingFragments);
    } else if (sel.kind === "spread") {
      if (visited.has(sel.name)) continue;
      const frag = fragments.get(sel.name);
      if (!frag) {
        missingFragments.push(sel.name);
        continue;
      }
      const nextVisited = new Set(visited);
      nextVisited.add(sel.name);
      const sub = expandSelectionFields(frag.selections, fragments, nextVisited);
      fields.push(...sub.fields);
      missingFragments.push(...sub.missingFragments);
    }
  }

  return { fields, missingFragments };
}

/** Mutations an agent may run on allowlisted repositories. Anything else is denied, including new ones GitHub adds. */
const COLLABORATION_MUTATIONS = new Set([
  "addAssigneesToAssignable", "addComment", "addDiscussionComment", "addLabelsToLabelable", "addPullRequestReview",
  "addPullRequestReviewComment", "addPullRequestReviewThread", "addPullRequestReviewThreadReply", "addReaction", "addSubIssue",
  "clearLabelsFromLabelable", "closeDiscussion", "closeIssue", "closePullRequest", "convertPullRequestToDraft",
  "createDiscussion", "createIssue", "createLabel", "createPullRequest", "deleteIssueComment", "deletePullRequestReview",
  "deletePullRequestReviewComment", "disablePullRequestAutoMerge", "dismissPullRequestReview", "lockLockable",
  "markDiscussionCommentAsAnswer", "markPullRequestReadyForReview", "minimizeComment", "pinIssue", "removeAssigneesFromAssignable",
  "removeLabelsFromLabelable", "removeReaction", "removeSubIssue", "reopenDiscussion", "reopenIssue", "reopenPullRequest",
  "replaceActorsForAssignable", "requestReviews", "requestReviewsByLogin", "resolveReviewThread", "submitPullRequestReview",
  "unlockLockable", "unminimizeComment", "unpinIssue", "unresolveReviewThread", "updateDiscussion", "updateDiscussionComment",
  "updateIssue", "updateIssueComment", "updateLabel", "updatePullRequest", "updatePullRequestBranch", "updatePullRequestReview",
  "updatePullRequestReviewComment",
]);

/** These move code, possibly onto a protected branch, so they need full mode like the matching git push does. */
const CODE_MUTATIONS = new Set([
  "createCommitOnBranch", "createRef", "enablePullRequestAutoMerge", "enqueuePullRequest", "mergeBranch", "mergePullRequest",
  "updateRef", "updateRefs",
]);

/** Ids that name a person, team or label, never a repository or something inside one. */
const NON_TARGET_ID_KEYS = new Set([
  "clientMutationId", "actorIds", "assigneeIds", "botIds", "teamIds", "userIds", "labelIds", "milestoneId", "issueTypeId",
  "statusId", "categoryId",
]);

/** Every other id in a mutation has to resolve to an allowlisted repository; an unreadable one makes the result null. */
function collectMutationTargets(resolvedArgs: Record<string, unknown>): { ids: string[]; repos: string[] } | null {
  const ids = new Set<string>();
  const repos = new Set<string>();
  let readable = true;
  const walk = (obj: unknown, depth: number): void => {
    if (!obj || typeof obj !== "object") return;
    if (depth > 8) { readable = false; return; }
    if (Array.isArray(obj)) {
      for (const item of obj) walk(item, depth + 1);
      return;
    }
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      if (value === null || value === undefined || NON_TARGET_ID_KEYS.has(key)) continue;
      if (key === "repositoryNameWithOwner") {
        if (typeof value === "string") repos.add(value);
        else readable = false;
      } else if (key === "id" || /Ids?$/.test(key)) {
        for (const entry of Array.isArray(value) ? value : [value]) {
          if (typeof entry === "string" && entry.trim()) ids.add(entry.trim());
          else readable = false;
        }
      } else walk(value, depth + 1);
    }
  };
  walk(resolvedArgs, 0);
  return readable ? { ids: [...ids], repos: [...repos] } : null;
}

/**
 * Fields that stay inside the repository they were reached from. A repository leads to its owner, the owner to
 * their organizations, and those to private repositories nobody allowlisted, so any other field with a selection
 * is denied. Checked against GitHub's schema: nothing here returns a user, organization, team or repository.
 */
const REPOSITORY_FIELDS = new Set([
  "nodes", "edges", "node", "pageInfo",
  "issue", "issues", "issueOrPullRequest", "pullRequest", "pullRequests", "label", "labels", "milestone", "milestones",
  "comment", "comments", "commentEdge", "review", "reviews", "latestReviews", "latestOpinionatedReviews", "reviewThreads", "thread",
  "pullRequestReview", "reactionGroups", "reviewRequests", "autoMergeRequest",
  "commit", "commits", "files", "statusCheckRollup", "contexts", "checkSuite", "checkSuites", "checkRuns", "steps", "workflowRun", "workflow",
  "checkRunCountsByState", "statusContextCountsByState", "status", "mergeCommit", "potentialMergeCommit",
  "defaultBranchRef", "ref", "refs", "baseRef", "headRef", "target", "history", "parents", "object", "tree", "entries", "blame", "ranges",
  "branchProtectionRule", "branchProtectionRules", "release", "releases", "latestRelease", "releaseAssets",
  "languages", "primaryLanguage", "licenseInfo", "repositoryTopics", "topic", "issueTemplates", "pullRequestTemplates", "contactLinks",
  "discussion", "discussions", "discussionCategories", "discussionCategory", "category", "answer", "replies", "replyTo",
  "assignable", "labelable", "lockedRecord", "minimizedComment", "reactable",
]);

/** Fields that can leave the repository. Only plain details such as a name or login may be read past them. */
const OUTWARD_FIELDS = new Set([
  "owner", "author", "authors", "committer", "user", "users", "actor", "creator", "editor", "mergedBy", "enabledBy", "resolvedBy",
  "assignees", "assignedActors", "assignableUsers", "mentionableUsers", "suggestedActors", "participants", "requestedReviewer",
  "headRepositoryOwner", "headRepository", "baseRepository", "repository", "parent", "templateRepository", "app",
  "closingIssuesReferences", "closedByPullRequestsReferences", "projectCards", "projectItems", "subject",
]);
const PLAIN_DETAIL_FIELDS = new Set([
  "nodes", "edges", "node", "pageInfo", "owner", "user", "organization", "repository", "requestedReviewer", "defaultBranchRef",
  "project", "column", "status",
]);

const MAX_SELECTED_FIELDS = 20_000;

/** The first field that could reach outside the repository, or null when the selection stays inside. */
function findEscapingField(selections: readonly GqlSelection[], fragments: ReadonlyMap<string, GqlFragmentDefNode>): string | null {
  let budget = MAX_SELECTED_FIELDS;
  const walk = (list: readonly GqlSelection[], outside: boolean, spreads: readonly string[]): string | null => {
    for (const selection of list) {
      if (--budget < 0) return "too many fields";
      let found: string | null = null;
      if (selection.kind === "inline") found = walk(selection.selections, outside, spreads);
      else if (selection.kind === "spread") {
        const fragment = fragments.get(selection.name);
        if (!fragment || spreads.includes(selection.name)) return `...${selection.name}`;
        found = walk(fragment.selections, outside, [...spreads, selection.name]);
      } else if (selection.selections.length > 0) {
        const { name, args } = selection;
        // A name or login here would pick some other repository or organization.
        const picks = "name" in args || "login" in args || "owner" in args;
        if (outside) {
          if (name === "fieldValueByName" ? false : !PLAIN_DETAIL_FIELDS.has(name) || picks) return name;
          found = walk(selection.selections, true, spreads);
        } else if (OUTWARD_FIELDS.has(name)) {
          if (picks) return name;
          found = walk(selection.selections, true, spreads);
        } else if (REPOSITORY_FIELDS.has(name)) found = walk(selection.selections, false, spreads);
        else return name;
      }
      if (found) return found;
    }
    return null;
  };
  return walk(selections, false, []);
}

/** `gh pr status` and `gh pr list --search` name their repository in the search text. Null when anything else could match. */
function searchedRepos(query: unknown): string[] | null {
  if (typeof query !== "string" || /["'()]/.test(query)) return null;
  const repos: string[] = [];
  for (const word of query.split(/\s+/)) {
    if (/^(or|not|and)$/i.test(word) || /^[-+]?(org|user|owner|enterprise):/i.test(word) || /^[-+]repo:/i.test(word)) return null;
    if (/^repo:/i.test(word)) repos.push(word.slice(5));
  }
  return repos.length > 0 ? repos : null;
}

export interface GraphqlInspectionInput {
  bodyBytes: Uint8Array;
  mode: "readonly" | "work" | "full";
  tainted: boolean;
  allowRepoDeletion: boolean;
  allowedRepos: readonly string[];
  dangerousMutations: readonly string[];
  normalizeRepoPair: (owner: string, repo: string) => string | null;
  matchRepoAllowlist: (repo: string, allowlist: readonly string[]) => boolean;
  resolvedNodes?: Readonly<Record<string, string | null>>;
}

export type GraphqlInspectionResult =
  | {
      allow: true;
      repo: string | null;
      action: "graphql.query" | "graphql.mutation" | "graphql.viewer";
    }
  | {
      allow: false;
      status: number;
      rule: string;
      reason: string;
      repo?: string | null;
      pendingNodeIds?: string[];
    };

const SAFE_VIEWER_LEAF_FIELDS = new Set([
  "__typename",
  "id",
  "databaseId",
  "login",
  "name",
  "email",
  "avatarUrl",
  "url",
]);

export function inspectGraphqlOperation(input: GraphqlInspectionInput): GraphqlInspectionResult {
  let parsed: { query?: unknown; variables?: unknown; operationName?: unknown };
  try {
    parsed = JSON.parse(new TextDecoder().decode(input.bodyBytes));
  } catch {
    return { allow: false, status: 400, rule: "graphql-invalid-json", reason: "Invalid GraphQL JSON payload." };
  }

  const query = typeof parsed?.query === "string" ? parsed.query : "";
  if (!query.trim()) {
    return { allow: false, status: 400, rule: "graphql-empty", reason: "Empty GraphQL query." };
  }

  let doc: GqlDocument;
  try {
    doc = parseGraphqlDocument(query);
  } catch (err) {
    return {
      allow: false,
      status: 400,
      rule: "graphql-parse-error",
      reason: `Unable to parse GraphQL document: ${err instanceof Error ? err.message : "syntax error"}`,
    };
  }

  if (doc.operations.length === 0) {
    return { allow: false, status: 400, rule: "graphql-empty", reason: "GraphQL document contains no operations." };
  }

  const opName = typeof parsed.operationName === "string" && parsed.operationName.trim() ? parsed.operationName.trim() : null;
  let op: GqlOperationNode | undefined;
  if (doc.operations.length === 1 && !opName) {
    op = doc.operations[0];
  } else if (opName) {
    op = doc.operations.find((o) => o.name === opName);
  }
  if (!op) {
    return {
      allow: false,
      status: 400,
      rule: "graphql-ambiguous-operation",
      reason: "GraphQL document must select one unambiguous operation.",
    };
  }

  if (op.opType === "subscription") {
    return {
      allow: false,
      status: 403,
      rule: "graphql-subscription-blocked",
      reason: "GraphQL subscriptions are blocked by Signet.",
    };
  }

  if (parsed.variables !== undefined && parsed.variables !== null && (typeof parsed.variables !== "object" || Array.isArray(parsed.variables))) {
    return { allow: false, status: 400, rule: "graphql-invalid-json", reason: "GraphQL variables must be a JSON object." };
  }
  const vars: Record<string, unknown> =
    parsed.variables && typeof parsed.variables === "object" && !Array.isArray(parsed.variables)
      ? (parsed.variables as Record<string, unknown>)
      : {};

  const expanded = expandSelectionFields(op.selections, doc.fragments);
  if (expanded.missingFragments.length > 0) {
    return {
      allow: false,
      status: 400,
      rule: "graphql-unknown-fragment",
      reason: `Unknown GraphQL fragment(s): ${expanded.missingFragments.join(", ")}.`,
    };
  }

  const rootFields = expanded.fields;
  if (rootFields.length === 0) {
    return { allow: false, status: 400, rule: "graphql-empty", reason: "GraphQL operation has no selected fields." };
  }

  const escapes = (selections: readonly GqlSelection[]): GraphqlInspectionResult | null => {
    const field = findEscapingField(selections, doc.fragments);
    if (!field) return null;
    return {
      allow: false,
      status: 403,
      rule: "graphql-nested-field-blocked",
      reason: `GraphQL field '${field}' can reach outside this chat's repositories. Use the REST API for this repository instead (gh api repos/<owner>/<repo>/...).`,
    };
  };
  const onAllowlist = (rawRepo: string): { ok: boolean; repo: string | null } => {
    const parts = rawRepo.split("/");
    const repo = parts.length === 2 ? input.normalizeRepoPair(parts[0]!, parts[1]!) : null;
    return { ok: repo !== null && input.matchRepoAllowlist(repo, input.allowedRepos), repo };
  };

  const dangerousSet = new Set(input.dangerousMutations.map((m) => m.toLowerCase()));

  // --- MUTATION ---
  if (op.opType === "mutation") {
    if (input.tainted) {
      return {
        allow: false,
        status: 403,
        rule: "ifc-taint-blocked",
        reason: "GraphQL mutation blocked: execution context is IFC-tainted (IFC_TAINT_BLOCKED).",
      };
    }
    if (input.mode === "readonly") {
      return {
        allow: false,
        status: 403,
        rule: "readonly-graphql-mutation-blocked",
        reason: "GraphQL mutations are blocked in readonly mode.",
      };
    }

    const requiredNodeIds = new Set<string>();
    const namedRepos: string[] = [];
    for (const field of rootFields) {
      if (field.name === "__typename") continue;
      const lower = field.name.toLowerCase();
      if (dangerousSet.has(lower)) {
        if (lower === "deleterepository" && input.allowRepoDeletion && input.mode === "full") {
          // still must pass node-ID resolution against allowlist below
        } else {
          return {
            allow: false,
            status: 403,
            rule: "graphql-dangerous-mutation",
            reason: `GraphQL operation '${field.name}' is blocked by Signet.`,
          };
        }
      }

      if (lower !== "deleterepository" && !COLLABORATION_MUTATIONS.has(field.name)) {
        if (!CODE_MUTATIONS.has(field.name)) {
          return { allow: false, status: 403, rule: "graphql-mutation-not-allowed", reason: `GraphQL mutation '${field.name}' is not on Signet's allowed list.` };
        }
        if (input.mode !== "full") {
          return {
            allow: false,
            status: 403,
            rule: "graphql-code-mutation-blocked",
            reason: `GraphQL mutation '${field.name}' can change a protected branch and is blocked in work mode. Push a branch and open a pull request.`,
          };
        }
      }
      const escaped = escapes(field.selections);
      if (escaped) return escaped;

      const resolvedArgs: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(field.args)) {
        resolvedArgs[k] = resolveGqlValue(v, vars, op.varDefaults);
      }
      const targets = collectMutationTargets(resolvedArgs);
      if (!targets || targets.ids.length + targets.repos.length === 0) {
        return {
          allow: false,
          status: 403,
          rule: "graphql-unscoped-mutation",
          reason: `GraphQL mutation '${field.name}' has no resolvable target node ID.`,
        };
      }
      for (const id of targets.ids) requiredNodeIds.add(id);
      for (const rawRepo of targets.repos) {
        const { ok, repo } = onAllowlist(rawRepo);
        if (!ok) return { allow: false, status: 403, rule: "repo-not-allowed", reason: `Repository '${repo ?? rawRepo}' is not in this chat's allowlist.`, repo };
        namedRepos.push(repo!);
      }
    }

    if (requiredNodeIds.size + namedRepos.length === 0) {
      return {
        allow: false,
        status: 403,
        rule: "graphql-unscoped-mutation",
        reason: "GraphQL mutation must target at least one resolvable repository node.",
      };
    }

    const unresolved = [...requiredNodeIds].filter(
      (id) => !input.resolvedNodes || !Object.prototype.hasOwnProperty.call(input.resolvedNodes, id),
    );
    if (unresolved.length > 0) {
      return {
        allow: false,
        status: 403,
        rule: "graphql-node-resolution-required",
        reason: "GraphQL mutation target node IDs must be resolved by Signet before execution.",
        pendingNodeIds: unresolved,
      };
    }

    const resolvedRepos: string[] = [...namedRepos];
    for (const id of requiredNodeIds) {
      const rawRepo = input.resolvedNodes?.[id];
      if (!rawRepo || typeof rawRepo !== "string") {
        return {
          allow: false,
          status: 403,
          rule: "graphql-unresolved-node",
          reason: `Target node ID '${id}' could not be resolved to an allowlisted repository.`,
        };
      }
      const { ok, repo } = onAllowlist(rawRepo);
      if (!ok || !repo) {
        return {
          allow: false,
          status: 403,
          rule: "repo-not-allowed",
          reason: `Target node '${id}' belongs to repository '${repo ?? rawRepo}', which is not in this chat's allowlist.`,
          repo,
        };
      }
      resolvedRepos.push(repo);
    }

    return {
      allow: true,
      repo: resolvedRepos[0] ?? null,
      action: "graphql.mutation",
    };
  }

  // --- QUERY ---
  const checkedRepos: string[] = [];
  const requiredNodeIds = new Set<string>();
  let sawViewerOrMeta = false;

  const checkRepoArgs = (ownerVal: unknown, nameVal: unknown): { ok: true; repo: string } | { ok: false; res: GraphqlInspectionResult } => {
    if (typeof ownerVal !== "string" || typeof nameVal !== "string" || !ownerVal.trim() || !nameVal.trim()) {
      return {
        ok: false,
        res: {
          allow: false,
          status: 403,
          rule: "graphql-unscoped-query",
          reason: "GraphQL repository() field must specify explicit owner and name.",
        },
      };
    }
    const repo = input.normalizeRepoPair(ownerVal, nameVal);
    if (!repo || !input.matchRepoAllowlist(repo, input.allowedRepos)) {
      return {
        ok: false,
        res: {
          allow: false,
          status: 403,
          rule: "repo-not-allowed",
          reason: `Repository '${repo ?? `${ownerVal}/${nameVal}`}' is not in this chat's allowlist.`,
          repo,
        },
      };
    }
    return { ok: true, repo };
  };

  for (const field of rootFields) {
    const fname = field.name;
    if (fname === "__typename" || fname === "rateLimit" || fname === "meta" || fname === "__type" || fname === "__schema") {
      sawViewerOrMeta = true;
      continue;
    }

    if (fname === "viewer") {
      const sub = expandSelectionFields(field.selections, doc.fragments);
      if (sub.missingFragments.length > 0) {
        return {
          allow: false,
          status: 400,
          rule: "graphql-unknown-fragment",
          reason: `Unknown GraphQL fragment(s): ${sub.missingFragments.join(", ")}.`,
        };
      }
      for (const vf of sub.fields) {
        if (!SAFE_VIEWER_LEAF_FIELDS.has(vf.name)) {
          return {
            allow: false,
            status: 403,
            rule: "graphql-viewer-field-blocked",
            reason: `GraphQL viewer.${vf.name} is outside allowed identity fields.`,
          };
        }
      }
      sawViewerOrMeta = true;
      continue;
    }

    if (fname === "repository") {
      const escaped = escapes(field.selections);
      if (escaped) return escaped;
      const ownerVal = resolveGqlValue(field.args.owner, vars, op.varDefaults);
      const nameVal = resolveGqlValue(field.args.name, vars, op.varDefaults);
      const checked = checkRepoArgs(ownerVal, nameVal);
      if (!checked.ok) return checked.res;
      checkedRepos.push(checked.repo);
      continue;
    }

    if (fname === "repositoryOwner" || fname === "organization" || fname === "user") {
      const loginVal = resolveGqlValue(field.args.login, vars, op.varDefaults);
      if (typeof loginVal !== "string" || !loginVal.trim()) {
        return {
          allow: false,
          status: 403,
          rule: "graphql-unscoped-query",
          reason: `GraphQL ${fname}() must specify login and narrow strictly to allowlisted repository() field(s).`,
        };
      }
      const sub = expandSelectionFields(field.selections, doc.fragments);
      if (sub.missingFragments.length > 0) {
        return {
          allow: false,
          status: 400,
          rule: "graphql-unknown-fragment",
          reason: `Unknown GraphQL fragment(s): ${sub.missingFragments.join(", ")}.`,
        };
      }
      let onlyIdentity = true;
      let sawRepoChild = false;
      for (const child of sub.fields) {
        if (["__typename", "login", "id", "name"].includes(child.name) && child.selections.length === 0) continue;
        onlyIdentity = false;
        if (child.name === "repository") {
          const escaped = escapes(child.selections);
          if (escaped) return escaped;
          const rName = resolveGqlValue(child.args.name, vars, op.varDefaults);
          const checked = checkRepoArgs(loginVal, rName);
          if (!checked.ok) return checked.res;
          checkedRepos.push(checked.repo);
          sawRepoChild = true;
          continue;
        }
        return {
          allow: false,
          status: 403,
          rule: "graphql-root-field-blocked",
          reason: `GraphQL ${fname}.${child.name} is outside repository scope and blocked by Signet.`,
        };
      }
      if (onlyIdentity) {
        // Who a login belongs to is public, and `gh issue create --assignee` has to look it up.
        sawViewerOrMeta = true;
        continue;
      }
      if (!sawRepoChild) {
        return {
          allow: false,
          status: 403,
          rule: "graphql-unscoped-query",
          reason: `GraphQL ${fname}() must select an allowlisted repository().`,
        };
      }
      continue;
    }

    if (fname === "node") {
      const escaped = escapes(field.selections);
      if (escaped) return escaped;
      const idVal = resolveGqlValue(field.args.id, vars, op.varDefaults);
      if (typeof idVal !== "string" || !idVal.trim()) {
        return {
          allow: false,
          status: 403,
          rule: "graphql-unscoped-query",
          reason: "GraphQL node() requires a string id argument.",
        };
      }
      requiredNodeIds.add(idVal.trim());
      continue;
    }

    if (fname === "nodes") {
      const escaped = escapes(field.selections);
      if (escaped) return escaped;
      const idsVal = resolveGqlValue(field.args.ids, vars, op.varDefaults);
      if (!Array.isArray(idsVal) || idsVal.length === 0) {
        return {
          allow: false,
          status: 403,
          rule: "graphql-unscoped-query",
          reason: "GraphQL nodes() requires a non-empty array of string ids.",
        };
      }
      for (const entry of idsVal) {
        if (typeof entry !== "string" || !entry.trim()) {
          return {
            allow: false,
            status: 403,
            rule: "graphql-unscoped-query",
            reason: "GraphQL nodes() ids must all be non-empty strings.",
          };
        }
        requiredNodeIds.add(entry.trim());
      }
      continue;
    }

    const searched = fname === "search" ? searchedRepos(resolveGqlValue(field.args.query, vars, op.varDefaults)) : null;
    if (searched && searched.every((name) => onAllowlist(name).ok)) {
      const escaped = escapes(field.selections);
      if (escaped) return escaped;
      checkedRepos.push(onAllowlist(searched[0]!).repo!);
      continue;
    }
    if (fname === "search") {
      return {
        allow: false,
        status: 403,
        rule: "graphql-search-blocked",
        reason: "Authenticated GraphQL search() must name only allowlisted repositories with repo:owner/name, without OR, NOT, quotes or brackets.",
      };
    }

    return {
      allow: false,
      status: 403,
      rule: "graphql-root-field-blocked",
      reason: `GraphQL root field '${fname}' is outside repository scope and blocked by Signet.`,
    };
  }

  if (requiredNodeIds.size > 0) {
    const unresolved = [...requiredNodeIds].filter(
      (id) => !input.resolvedNodes || !Object.prototype.hasOwnProperty.call(input.resolvedNodes, id),
    );
    if (unresolved.length > 0) {
      return {
        allow: false,
        status: 403,
        rule: "graphql-node-resolution-required",
        reason: "GraphQL node() / nodes() IDs must be resolved by Signet before execution.",
        pendingNodeIds: unresolved,
      };
    }

    for (const id of requiredNodeIds) {
      const rawRepo = input.resolvedNodes?.[id];
      if (!rawRepo || typeof rawRepo !== "string") {
        return {
          allow: false,
          status: 403,
          rule: "graphql-unresolved-node",
          reason: `GraphQL node '${id}' could not be resolved to an allowlisted repository.`,
        };
      }
      const { ok, repo } = onAllowlist(rawRepo);
      if (!ok || !repo) {
        return {
          allow: false,
          status: 403,
          rule: "repo-not-allowed",
          reason: `GraphQL node '${id}' belongs to repository '${repo ?? rawRepo}', which is not in this chat's allowlist.`,
          repo,
        };
      }
      checkedRepos.push(repo);
    }
  }

  if (checkedRepos.length > 0) {
    return {
      allow: true,
      repo: checkedRepos[0]!,
      action: "graphql.query",
    };
  }

  if (sawViewerOrMeta) {
    return {
      allow: true,
      repo: null,
      action: "graphql.viewer",
    };
  }

  return {
    allow: false,
    status: 403,
    rule: "graphql-unscoped-query",
    reason: "GraphQL query must target an allowlisted repository.",
  };
}

/**
 * Worker-side GitHub GraphQL lookup resolving opaque node IDs to `owner/repo`
 * (`nameWithOwner`). Runs strictly in the trusted Worker with the brokered token;
 * never exposed to the sandbox.
 */
const SIGNET_NODE_LOOKUP_QUERY = `query SignetResolveNodes($ids: [ID!]!) {
  nodes(ids: $ids) {
    __typename
    ... on Repository { nameWithOwner }
    ... on RepositoryNode { repository { nameWithOwner } }
    ... on Ref { repository { nameWithOwner } }
    ... on PullRequestReviewThread { repository { nameWithOwner } }
  }
}`;

export async function resolveGraphqlNodeRepos(
  ids: readonly string[],
  realToken: string,
  fetcher: (req: Request) => Promise<Response>,
  endpoint = "https://api.github.com/graphql",
): Promise<Record<string, string | null>> {
  const uniqueIds = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
  const out: Record<string, string | null> = {};
  for (const id of uniqueIds) out[id] = null;
  if (uniqueIds.length === 0) return out;

  const lookupReq = new Request(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${realToken}`,
      "user-agent": "my-ax-signet/0.1",
    },
    body: JSON.stringify({
      query: SIGNET_NODE_LOOKUP_QUERY,
      variables: { ids: uniqueIds },
    }),
  });

  const res = await fetcher(lookupReq);
  if (!res.ok) return out;

  let payload: { data?: { nodes?: Array<Record<string, unknown> | null> } };
  try {
    payload = (await res.json()) as { data?: { nodes?: Array<Record<string, unknown> | null> } };
  } catch {
    return out;
  }

  const nodes = payload?.data?.nodes;
  if (!Array.isArray(nodes)) return out;

  for (let i = 0; i < uniqueIds.length; i++) {
    const id = uniqueIds[i]!;
    const node = nodes[i];
    if (!node || typeof node !== "object") {
      out[id] = null;
      continue;
    }
    const direct = typeof node.nameWithOwner === "string" ? node.nameWithOwner : null;
    const nested =
      node.repository && typeof node.repository === "object" && typeof (node.repository as Record<string, unknown>).nameWithOwner === "string"
        ? ((node.repository as Record<string, unknown>).nameWithOwner as string)
        : null;
    const found = (direct ?? nested)?.trim().toLowerCase() ?? null;
    out[id] = found && found.includes("/") ? found : null;
  }

  return out;
}
