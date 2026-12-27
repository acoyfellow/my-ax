import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createSignetHandler, type SignetPolicy } from "./signet";

const REPOS: Record<string, string> = { R_1: "acme/app", I_1: "acme/app", PR_1: "acme/app", X_1: "other/secret" };
const policy: SignetPolicy = { sessionId: "s", allowedRepos: ["acme/*"], mode: "work" };

async function ask(body: unknown, options: { mode?: SignetPolicy["mode"]; url?: string } = {}) {
  const sent: Array<{ body: string; headers: Headers }> = [];
  const handler = createSignetHandler({
    resolveToken: () => "synthetic-token-value",
    fetcher: async (request) => {
      const text = await request.text();
      if (text.includes("SignetResolveNodes")) {
        const { variables } = JSON.parse(text) as { variables: { ids: string[] } };
        return Response.json({ data: { nodes: variables.ids.map((id) => REPOS[id] ? { repository: { nameWithOwner: REPOS[id] } } : null) } });
      }
      sent.push({ body: text, headers: request.headers });
      return Response.json({ data: {} });
    },
  });
  const response = await handler(
    new Request(options.url ?? "https://api.github.com/graphql", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }),
    {},
    { params: { ...policy, mode: options.mode ?? "work" } },
  );
  return { status: response.status, rule: response.headers.get("x-signet-rule"), sent };
}
const repo = (inside: string) => ({ query: `{repository(owner:"acme",name:"app"){${inside}}}` });
const mutation = (inside: string) => ({ query: `mutation{${inside}{clientMutationId}}` });

test("every request the gh CLI made in a recorded session is still allowed", async () => {
  const recorded = JSON.parse(readFileSync(new URL("./signet-gh-requests.fixture.json", import.meta.url), "utf8")) as Array<{ command: string; query: string; variables: unknown }>;
  assert.ok(recorded.length > 30);
  for (const { command, ...body } of recorded) {
    const result = await ask(body);
    assert.equal(result.status, 200, `${command}: ${result.rule} ${body.query.slice(0, 200)}`);
    assert.deepEqual(JSON.parse(result.sent[0]!.body), body);
  }
});

test("a query cannot walk from an allowed repository to someone's other repositories", async () => {
  for (const inside of [
    "owner{... on User{organizations(first:9){nodes{repositories(first:9){nodes{name}}}}}}",
    'owner{... on User{organization(login:"other"){repository(name:"secret"){id}}}}',
    'owner{repository(name:"secret"){id}}',
    "owner{repositories(first:9){nodes{name}}}",
    "issues(first:1){nodes{author{... on User{gists(first:9){nodes{name}}}}}}",
    "parent{object(expression:\"HEAD:x\"){... on Blob{text}}}",
    "forks(first:1){nodes{name}}",
    "aNewField{name}",
    "a:owner{b:organizations(first:9){nodes{login}}}",
  ]) assert.equal((await ask(repo(inside))).rule, "graphql-nested-field-blocked", inside);
  const spread = { query: 'query{repository(owner:"acme",name:"app"){...A}} fragment A on Repository{owner{...B}} fragment B on User{organizations(first:9){nodes{login}}}' };
  assert.equal((await ask(spread)).rule, "graphql-nested-field-blocked");
  assert.equal((await ask({ query: 'mutation{addComment(input:{subjectId:"I_1",body:"x"}){subject{... on Issue{author{... on User{organizations(first:9){nodes{id}}}}}}}}' })).rule, "graphql-nested-field-blocked");
  assert.equal((await ask({ query: '{node(id:"I_1"){... on Issue{repository{owner{... on User{organizations(first:9){nodes{id}}}}}}}}' })).rule, "graphql-nested-field-blocked");
});

test("fragments that loop or multiply are refused", async () => {
  const loop = { query: '{repository(owner:"acme",name:"app"){...A}} fragment A on Repository{issues(first:1){nodes{...B}}} fragment B on Issue{comments(first:1){nodes{...B}}}' };
  assert.equal((await ask(loop)).status, 403);
  const many = Array.from({ length: 24 }, (_, i) => `fragment F${i} on Repository{...F${i + 1} ...F${i + 1}}`).join(" ");
  assert.equal((await ask({ query: `{repository(owner:"acme",name:"app"){...F0}} ${many} fragment F24 on Repository{id}` })).status, 403);
});

test("mutations that move code need full mode, and unknown ones are never allowed", async () => {
  for (const change of [
    'updateRef(input:{refId:"R_1",oid:"a",force:true})',
    'updateRefs(input:{repositoryId:"R_1",refUpdates:[{name:"refs/heads/main",afterOid:"a",force:true}]})',
    'mergeBranch(input:{repositoryId:"R_1",base:"main",head:"x"})',
    'createCommitOnBranch(input:{branch:{repositoryNameWithOwner:"acme/app",branchName:"main"}})',
    'mergePullRequest(input:{pullRequestId:"PR_1"})',
  ]) {
    assert.equal((await ask(mutation(change))).rule, "graphql-code-mutation-blocked", change);
    assert.equal((await ask(mutation(change), { mode: "full" })).status, 200, change);
  }
  for (const change of ['cloneTemplateRepository(input:{repositoryId:"R_1",ownerId:"U_1",name:"x",visibility:PUBLIC})', 'somethingNew(input:{repositoryId:"R_1"})']) {
    assert.equal((await ask(mutation(change), { mode: "full" })).rule, "graphql-mutation-not-allowed", change);
  }
  assert.equal((await ask(mutation('createCommitOnBranch(input:{branch:{repositoryNameWithOwner:"other/secret",branchName:"x"}})'), { mode: "full" })).rule, "repo-not-allowed");
});

test("every id in a mutation has to be on the allowlist, not only the first", async () => {
  assert.equal((await ask(mutation('addSubIssue(input:{issueId:"I_1",subIssueId:"X_1"})'))).rule, "repo-not-allowed");
  assert.equal((await ask(mutation('createPullRequest(input:{repositoryId:"R_1",headRepositoryId:"X_1",baseRefName:"main",headRefName:"x",title:"t"})'))).rule, "repo-not-allowed");
  assert.equal((await ask(mutation('createIssue(input:{repositoryId:"R_1",title:"t",projectV2Ids:["P_9"]})'))).rule, "graphql-unresolved-node");
  assert.equal((await ask(mutation('addComment(input:{subjectId:7,body:"x"})'))).rule, "graphql-unscoped-mutation");
});

test("GitHub receives exactly the request that was checked", async () => {
  const withDefault = { query: 'query($o:String="acme"){repository(owner:$o,name:"app"){id}}' };
  const vars = encodeURIComponent('{"o":"other"}');
  assert.equal((await ask(withDefault, { url: `https://api.github.com/graphql?variables=${vars}` })).rule, "graphql-uninspected");
  assert.equal((await ask({ ...withDefault, variables: '{"o":"other"}' })).rule, "graphql-invalid-json");
  const doubled = await ask(`{"query":"{repository(owner:\\"other\\",name:\\"secret\\"){id}}","extra":1,"query":${JSON.stringify(repo("id").query)}}`);
  assert.equal(doubled.status, 200);
  assert.deepEqual(JSON.parse(doubled.sent[0]!.body), repo("id"));
  assert.equal(doubled.sent[0]!.body.includes("other"), false);
  for (const query of [
    '{repository(owner:"acme",name:"app",owner:"other"){id}}',
    'query($o:String="acme",$o:String="other"){repository(owner:$o,name:"app"){id}}',
    'query A{repository(owner:"acme",name:"app"){id}} query A{viewer{login}}',
  ]) assert.equal((await ask({ query })).rule, "graphql-parse-error", query);
  for (const owner of ['"\\u006fther"', '"""other"""', '"acme" # "\n owner2:"x"']) assert.notEqual((await ask({ query: `{repository(owner:${owner},name:"secret"){organizations{id}}}` })).status, 200, owner);
  assert.equal((await ask({ query: '{repository(owner:"\\u006fther",name:"secret"){id}}' })).rule, "repo-not-allowed");
});

test("search only covers repositories it names", async () => {
  const search = (query: string) => ask({ query: "query($q:String!){search(query:$q,type:ISSUE,first:9){nodes{... on Issue{title}}}}", variables: { q: query } });
  assert.equal((await search("repo:acme/app is:open review-requested:@me")).status, 200);
  for (const query of ["is:open", "repo:other/secret", "repo:acme/app repo:other/secret", "repo:acme/app OR is:open", "repo:acme/app org:other", "-repo:acme/app", "(repo:acme/app)", 'repo:acme/app "x'])
    assert.equal((await search(query)).rule, "graphql-search-blocked", query);
});

test("REST changes to a protected branch need full mode too", async () => {
  const handler = createSignetHandler({ resolveToken: () => "synthetic-token-value", fetcher: async () => Response.json({}) });
  const call = (method: string, path: string, mode: SignetPolicy["mode"]) => handler(new Request(`https://api.github.com/repos/acme/app/${path}`, { method, body: "{}" }), {}, { params: { ...policy, mode } });
  for (const [method, path] of [["PUT", "pulls/1/merge"], ["PUT", "contents/README.md"], ["POST", "merges"], ["POST", "merge-upstream"], ["POST", "branches/main/rename"]] as const) {
    assert.equal((await call(method, path, "work")).headers.get("x-signet-rule"), "protected-branch-blocked", path);
    assert.equal((await call(method, path, "full")).status, 200, path);
  }
  assert.equal((await call("POST", "pulls", "work")).status, 200);
  assert.equal((await call("POST", "issues/1/comments", "work")).status, 200);
});
