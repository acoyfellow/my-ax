import assert from "node:assert/strict";
import { test } from "node:test";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  defaultAgentSettings,
  hasAgentOverrides,
  resolveEffectiveSettings,
  sanitizeAgentSettings,
} from "../agent-settings";
import {
  installOpenAIGatewayModels,
  OPENAI_GATEWAY_API_KEY_PLACEHOLDER,
  PI_OPENAI_GATEWAY_PROVIDER_ID,
} from "./gateway-models";
import {
  ASTRA_PERSISTENT_MODEL_ID,
  buildPersistentReasoningPayload,
  buildPublicPersistentStatus,
  createPersistentReasoningRuntime,
  isDeadlineExpired,
  isExpiredDeadlineApiError,
  MAX_PERSISTENT_OUTPUT_RECORDS,
  PERSISTENT_META_KEY,
  PERSISTENT_REC_PREFIX,
  persistentWatchdogLimits,
  wrapPersistentReasoningFetch,
  type PersistentReasoningKvStore,
} from "./persistent-reasoning";

function createMemoryKv(): PersistentReasoningKvStore & { dump: Map<string, unknown> } {
  const dump = new Map<string, unknown>();
  return {
    dump,
    get<T>(key: string): T | undefined {
      return dump.get(key) as T | undefined;
    },
    put(key: string, value: unknown): void {
      dump.set(key, structuredClone(value));
    },
    delete(key: string): void {
      dump.delete(key);
    },
  };
}

function sseResponse(events: unknown[]): Response {
  const body = events.map((ev) => `data: ${JSON.stringify(ev)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

test("persistentReasoning is opt-in, default off, and activates only for gpt-6.3-astra", () => {
  const defaults = defaultAgentSettings();
  assert.equal(defaults.persistentReasoning, false);
  assert.equal(hasAgentOverrides(defaults), false);

  const sanitizedDefault = sanitizeAgentSettings({});
  assert.equal(sanitizedDefault.persistentReasoning, false);

  const sanitizedOn = sanitizeAgentSettings({ model: ASTRA_PERSISTENT_MODEL_ID, persistentReasoning: true });
  assert.equal(sanitizedOn.persistentReasoning, true);
  assert.equal(hasAgentOverrides(sanitizedOn), true);

  const effectiveAstra = resolveEffectiveSettings(sanitizedOn, {});
  assert.equal(effectiveAstra.persistentReasoning, true);

  const effectiveOff = resolveEffectiveSettings(sanitizeAgentSettings({ model: ASTRA_PERSISTENT_MODEL_ID }), {});
  assert.equal(effectiveOff.persistentReasoning, false);

  const effectiveOther = resolveEffectiveSettings(
    sanitizeAgentSettings({ model: "gpt-6.2-astra", persistentReasoning: true }),
    {},
  );
  assert.equal(effectiveOther.persistentReasoning, false);

  const effectiveClaude = resolveEffectiveSettings(
    sanitizeAgentSettings({ model: "claude-opus-5-5", persistentReasoning: true }),
    {},
  );
  assert.equal(effectiveClaude.persistentReasoning, false);
});

test("standard mode (default off) leaves OpenAI Responses payload untouched without clock or persistent deadline", async () => {
  const kv = createMemoryKv();
  const runtime = createPersistentReasoningRuntime(kv, () => false);
  const models = createModels();
  installOpenAIGatewayModels(
    models as never,
    { baseURL: "https://gw.example/openai", headers: { "cf-access-token": "tok" } },
    { persistentReasoning: runtime },
  );
  const astra = models.getModel(PI_OPENAI_GATEWAY_PROVIDER_ID, ASTRA_PERSISTENT_MODEL_ID);
  assert.ok(astra);
  const provider = models.getProvider(PI_OPENAI_GATEWAY_PROVIDER_ID);
  assert.ok(provider);

  let sentBody: Record<string, unknown> | null = null;
  const fakeFetch: typeof fetch = async (_input, init) => {
    sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return sseResponse([
      {
        type: "response.completed",
        response: {
          id: "resp_std_1",
          model: ASTRA_PERSISTENT_MODEL_ID,
          status: "completed",
          output: [
            {
              type: "message",
              id: "msg_std_1",
              role: "assistant",
              status: "completed",
              phase: "final_answer",
              content: [{ type: "output_text", text: "ok" }],
            },
          ],
          usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
        },
      },
    ]);
  };

  const stream = provider.streamSimple(
    astra,
    { messages: [{ role: "user", content: "hello", timestamp: Date.now() }] } as never,
    {
      apiKey: OPENAI_GATEWAY_API_KEY_PLACEHOLDER,
      headers: { "cf-access-token": "tok" },
      reasoning: "high",
      fetch: fakeFetch,
    } as never,
  );
  for await (const _ev of stream) {
    void _ev;
  }

  assert.ok(sentBody);
  const body = sentBody as Record<string, unknown>;
  const reasoning = body.reasoning as Record<string, unknown> | undefined;
  assert.equal(reasoning?.experimental, undefined);
  assert.equal(typeof reasoning?.effort, "string");
  const tools = Array.isArray(body.tools) ? body.tools : [];
  assert.equal(tools.some((t) => (t as { type?: string }).type === "clock"), false);
  assert.equal(kv.dump.has(PERSISTENT_META_KEY), false);
});

test("lossless 2-turn persistent tool roundtrip preserves timing, phase, encrypted reasoning, and tool IDs across DO restart", async () => {
  const kv = createMemoryKv();
  let fakeNow = Date.parse("2026-12-13T15:00:00Z");
  const clock = () => fakeNow;

  const turn1Output = [
    {
      type: "reasoning_deadline",
      id: "rd_1",
      deadline: "2026-12-14T15:00:00Z",
      reason: "activated",
    },
    {
      type: "current_time_reminder",
      id: "ctr_1",
      current_time: "2026-12-13T15:00:00Z",
    },
    {
      type: "clock_call",
      id: "cc_1",
      call_id: "call_clock_1",
    },
    {
      type: "clock_call_output",
      id: "cco_1",
      call_id: "call_clock_1",
      output: "2026-12-13T15:00:01Z",
    },
    {
      type: "reasoning",
      id: "rs_1",
      summary: [{ type: "summary_text", text: "private step" }],
      encrypted_content: "ENCRYPTED_REASONING_BLOB_1",
    },
    {
      type: "message",
      id: "msg_commentary_1",
      role: "assistant",
      status: "completed",
      phase: "commentary",
      content: [{ type: "output_text", text: "Checking tool now." }],
    },
    {
      type: "function_call",
      id: "fc_1",
      call_id: "call_tool_1",
      name: "ping_probe",
      arguments: JSON.stringify({ tag: "step1" }),
      status: "completed",
    },
  ];

  const runtime1 = createPersistentReasoningRuntime(kv, () => true, clock);
  const models1 = createModels();
  installOpenAIGatewayModels(
    models1 as never,
    { baseURL: "https://gw.example/openai", headers: { "cf-access-token": "tok" } },
    { persistentReasoning: runtime1 },
  );
  const astra1 = models1.getModel(PI_OPENAI_GATEWAY_PROVIDER_ID, ASTRA_PERSISTENT_MODEL_ID)!;
  const provider1 = models1.getProvider(PI_OPENAI_GATEWAY_PROVIDER_ID)!;

  let turn1Payload: Record<string, unknown> | null = null;
  let turn1AuthHeader: string | null = "unset";
  const fetchTurn1: typeof fetch = async (_input, init) => {
    turn1AuthHeader = new Headers(init?.headers).get("authorization");
    turn1Payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return sseResponse([
      ...turn1Output.map((item, idx) => ({ type: "response.output_item.done", output_index: idx, item })),
      {
        type: "response.completed",
        response: {
          id: "resp_persist_1",
          model: ASTRA_PERSISTENT_MODEL_ID,
          status: "completed",
          output: turn1Output,
          usage: { input_tokens: 120, output_tokens: 40, total_tokens: 160 },
        },
      },
    ]);
  };

  let assistantTurn1: Record<string, unknown> | null = null;
  const stream1 = provider1.streamSimple(
    astra1,
    {
      messages: [
        { role: "user", content: "Run ping_probe.", timestamp: fakeNow },
      ],
      tools: [
        {
          name: "ping_probe",
          description: "Ping",
          parameters: { type: "object", properties: { tag: { type: "string" } }, required: ["tag"] },
        },
      ],
    } as never,
    {
      apiKey: OPENAI_GATEWAY_API_KEY_PLACEHOLDER,
      headers: { "cf-access-token": "tok" },
      reasoning: "high",
      fetch: fetchTurn1,
    } as never,
  );
  for await (const ev of stream1) {
    if (ev.type === "done") assistantTurn1 = ev.message as unknown as Record<string, unknown>;
  }

  assert.equal(turn1AuthHeader, null);
  assert.ok(turn1Payload);
  const p1 = turn1Payload as Record<string, unknown>;
  assert.equal(p1.store, false);
  assert.equal(p1.truncation, undefined);
  assert.deepEqual(p1.reasoning, { experimental: { persistent: { deadline: "24h" } } });
  assert.ok(Array.isArray(p1.include) && p1.include.includes("reasoning.encrypted_content"));
  assert.ok(Array.isArray(p1.tools) && p1.tools.some((t) => (t as { type?: string }).type === "clock"));
  assert.ok(
    Array.isArray(p1.input)
      && !p1.input.some(
        (item) =>
          (item as { type?: string; reasoning?: { effort?: unknown } }).type === "configuration_update"
          && "effort" in ((item as { reasoning?: Record<string, unknown> }).reasoning ?? {}),
      ),
  );
  assert.ok(assistantTurn1);
  assert.equal(assistantTurn1.responseId, "resp_persist_1");

  const publicStatus = buildPublicPersistentStatus({
    enabled: true,
    modelId: ASTRA_PERSISTENT_MODEL_ID,
    meta: runtime1.readMeta(),
    now: fakeNow,
  });
  assert.equal(publicStatus.active, true);
  assert.equal(publicStatus.deadline, "2026-12-14T15:00:00Z");
  assert.equal(publicStatus.reason, "activated");
  assert.equal(publicStatus.expired, false);
  assert.equal(publicStatus.outputCount, turn1Output.length);
  assert.equal(JSON.stringify(publicStatus).includes("ENCRYPTED_REASONING_BLOB_1"), false);
  assert.equal(JSON.stringify(publicStatus).includes("private step"), false);

  fakeNow += 5_000;
  const runtime2 = createPersistentReasoningRuntime(kv, () => true, clock);
  const models2 = createModels();
  installOpenAIGatewayModels(
    models2 as never,
    { baseURL: "https://gw.example/openai", headers: { "cf-access-token": "tok" } },
    { persistentReasoning: runtime2 },
  );
  const astra2 = models2.getModel(PI_OPENAI_GATEWAY_PROVIDER_ID, ASTRA_PERSISTENT_MODEL_ID)!;
  const provider2 = models2.getProvider(PI_OPENAI_GATEWAY_PROVIDER_ID)!;

  let turn2Payload: Record<string, unknown> | null = null;
  const turn2Output = [
    {
      type: "current_time_reminder",
      id: "ctr_2",
      current_time: "2026-12-13T15:00:05Z",
    },
    {
      type: "message",
      id: "msg_final_2",
      role: "assistant",
      status: "completed",
      phase: "final_answer",
      content: [{ type: "output_text", text: "Echoed step1-ok." }],
    },
  ];
  const fetchTurn2: typeof fetch = async (_input, init) => {
    turn2Payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return sseResponse([
      ...turn2Output.map((item, idx) => ({ type: "response.output_item.done", output_index: idx, item })),
      {
        type: "response.completed",
        response: {
          id: "resp_persist_2",
          model: ASTRA_PERSISTENT_MODEL_ID,
          status: "completed",
          output: turn2Output,
          usage: { input_tokens: 210, output_tokens: 18, total_tokens: 228 },
        },
      },
    ]);
  };

  let assistantTurn2: Record<string, unknown> | null = null;
  const stream2 = provider2.streamSimple(
    astra2,
    {
      messages: [
        { role: "user", content: "Run ping_probe.", timestamp: fakeNow - 5_000 },
        assistantTurn1,
        {
          role: "toolResult",
          toolCallId: "call_tool_1|fc_1",
          toolName: "ping_probe",
          content: [{ type: "text", text: JSON.stringify({ echoed: "step1-ok" }) }],
          isError: false,
          timestamp: fakeNow,
        },
      ],
      tools: [
        {
          name: "ping_probe",
          description: "Ping",
          parameters: { type: "object", properties: { tag: { type: "string" } }, required: ["tag"] },
        },
      ],
    } as never,
    {
      apiKey: OPENAI_GATEWAY_API_KEY_PLACEHOLDER,
      headers: { "cf-access-token": "tok" },
      fetch: fetchTurn2,
    } as never,
  );
  for await (const ev of stream2) {
    if (ev.type === "done") assistantTurn2 = ev.message as unknown as Record<string, unknown>;
  }

  assert.ok(turn2Payload);
  const p2 = turn2Payload as Record<string, unknown>;
  const input2 = p2.input as Record<string, unknown>[];
  const replayStart = input2.findIndex((item) => item.type === "reasoning_deadline");
  assert.ok(replayStart >= 0, "turn 2 must replay reasoning_deadline verbatim");
  assert.deepEqual(input2.slice(replayStart, replayStart + turn1Output.length), turn1Output);
  const toolOutputItem = input2[replayStart + turn1Output.length];
  assert.equal(toolOutputItem?.type, "function_call_output");
  assert.equal(toolOutputItem?.call_id, "call_tool_1");
  assert.ok(assistantTurn2);
  assert.equal(runtime2.readMeta().deadline, "2026-12-14T15:00:00Z");
  assert.equal(runtime2.readMeta().lastResponseId, "resp_persist_2");
});

test("expiry handling marks reasoning_deadline_exceeded and appends configuration_update renewal after tool result", async () => {
  const kv = createMemoryKv();
  let fakeNow = Date.parse("2026-12-13T15:00:00Z");
  const runtime = createPersistentReasoningRuntime(kv, () => true, () => fakeNow);

  runtime.recordResponse({
    id: "resp_exp_1",
    model: ASTRA_PERSISTENT_MODEL_ID,
    status: "incomplete",
    incomplete_details: { reason: "reasoning_deadline_exceeded" },
    output: [
      { type: "reasoning_deadline", id: "rd_exp", deadline: "2026-12-14T15:00:00Z", reason: "activated" },
      { type: "function_call", id: "fc_exp", call_id: "call_exp", name: "slow_tool", arguments: "{}" },
    ],
  });

  const meta = runtime.readMeta();
  assert.equal(meta.lastStatus, "incomplete");
  assert.equal(meta.lastIncompleteReason, "reasoning_deadline_exceeded");
  assert.equal(meta.pendingRenewal, true);
  assert.equal(meta.deadlineExpiredAt, fakeNow);

  fakeNow = Date.parse("2026-12-14T16:00:00Z");
  assert.equal(isDeadlineExpired(meta.deadline, fakeNow, 0), true);

  const built = buildPersistentReasoningPayload({
    params: {
      model: ASTRA_PERSISTENT_MODEL_ID,
      input: [
        { role: "user", content: [{ type: "input_text", text: "start" }] },
        { type: "function_call", id: "fc_exp", call_id: "call_exp", name: "slow_tool", arguments: "{}" },
        { type: "function_call_output", call_id: "call_exp", output: "finished at hour 25" },
      ],
      tools: [],
    },
    messages: [
      { role: "user", content: "start" },
      {
        role: "assistant",
        model: ASTRA_PERSISTENT_MODEL_ID,
        responseId: "resp_exp_1",
        stopReason: "toolUse",
        content: [{ type: "toolCall", id: "call_exp|fc_exp", name: "slow_tool", arguments: {} }],
      },
      { role: "toolResult", toolCallId: "call_exp|fc_exp", content: [{ type: "text", text: "finished at hour 25" }] },
    ],
    modelId: ASTRA_PERSISTENT_MODEL_ID,
    meta,
    readRecord: runtime.readRecord,
    now: fakeNow,
  });

  assert.equal(built.renewalAppended, true);
  const input = built.params.input as Record<string, unknown>[];
  assert.deepEqual(input[input.length - 1], {
    type: "configuration_update",
    reasoning: { experimental: { persistent: { deadline: "24h" } } },
  });
});

test("wrapPersistentReasoningFetch retries once with configuration_update on HTTP 400 expired deadline and respects AbortSignal", async () => {
  assert.equal(isExpiredDeadlineApiError(400, '{"error":{"message":"reasoning_deadline exceeded"}}'), true);
  assert.equal(isExpiredDeadlineApiError(400, '{"error":{"message":"invalid json"}}'), false);
  assert.equal(isExpiredDeadlineApiError(500, '{"error":{"message":"reasoning_deadline exceeded"}}'), false);

  let attempts = 0;
  let expiredHooks = 0;
  const seenInputs: unknown[][] = [];
  const wrapped = wrapPersistentReasoningFetch(
    async (_url, init) => {
      attempts += 1;
      const body = JSON.parse(String(init?.body ?? "{}")) as { input: unknown[] };
      seenInputs.push(body.input);
      if (attempts === 1) {
        return new Response(JSON.stringify({ error: { message: "reasoning_deadline has expired" } }), { status: 400 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
    { onExpiredRejected: () => { expiredHooks += 1; } },
  );

  const res = await wrapped("https://gw.example/openai/responses", {
    method: "POST",
    body: JSON.stringify({ input: [{ type: "function_call_output", call_id: "call_1", output: "done" }] }),
  });
  assert.equal(res.status, 200);
  assert.equal(attempts, 2);
  assert.equal(expiredHooks, 1);
  assert.deepEqual(seenInputs[1][seenInputs[1].length - 1], {
    type: "configuration_update",
    reasoning: { experimental: { persistent: { deadline: "24h" } } },
  });

  const controller = new AbortController();
  controller.abort();
  let abortedAttempts = 0;
  const wrappedAborted = wrapPersistentReasoningFetch(
    async () => {
      abortedAttempts += 1;
      return new Response(JSON.stringify({ error: { message: "reasoning_deadline has expired" } }), { status: 400 });
    },
    { onExpiredRejected: () => {} },
  );
  const abortedRes = await wrappedAborted("https://gw.example/openai/responses", {
    method: "POST",
    signal: controller.signal,
    body: JSON.stringify({ input: [{ type: "function_call_output", call_id: "call_1", output: "done" }] }),
  });
  assert.equal(abortedRes.status, 400);
  assert.equal(abortedAttempts, 1);
});

test("KV pruning, clearHistory, and persistent watchdog limits stay bounded and deterministic", () => {
  const kv = createMemoryKv();
  let now = Date.parse("2026-12-13T00:00:00Z");
  const runtime = createPersistentReasoningRuntime(kv, () => true, () => now);

  for (let i = 0; i < MAX_PERSISTENT_OUTPUT_RECORDS + 5; i += 1) {
    now += 1000;
    runtime.recordResponse({
      id: `resp_${i}`,
      model: ASTRA_PERSISTENT_MODEL_ID,
      status: "completed",
      output: [{ type: "reasoning_deadline", id: `rd_${i}`, deadline: "2026-12-14T00:00:00Z", reason: "activated" }],
    });
  }

  const meta = runtime.readMeta();
  assert.equal(meta.responseIds.length, MAX_PERSISTENT_OUTPUT_RECORDS);
  assert.equal(kv.dump.has(`${PERSISTENT_REC_PREFIX}resp_0`), false);
  assert.equal(kv.dump.has(`${PERSISTENT_REC_PREFIX}resp_${MAX_PERSISTENT_OUTPUT_RECORDS + 4}`), true);

  const limits = persistentWatchdogLimits({ idleMs: 240_000, toolMs: 660_000 }, meta, Date.parse("2026-12-13T12:00:00Z"));
  assert.ok(limits.idleMs > 12 * 60 * 60 * 1000);
  assert.ok(limits.toolMs > 12 * 60 * 60 * 1000);

  runtime.clearHistory();
  assert.equal(kv.dump.size, 0);
});

test('Astra standard → persistent → standard → persistent in one session, including tool continuation', async () => {
  let enabled = false;
  const runtime = createPersistentReasoningRuntime(createMemoryKv(), () => enabled);
  const models = createModels();
  installOpenAIGatewayModels(models as never, {baseURL:'https://gw.example/openai', headers:{}}, {persistentReasoning:runtime});
  const provider = models.getProvider(PI_OPENAI_GATEWAY_PROVIDER_ID)!;
  const astra = models.getModel(PI_OPENAI_GATEWAY_PROVIDER_ID, ASTRA_PERSISTENT_MODEL_ID)!;
  const messages: Record<string, unknown>[] = [];
  const update = {type:'configuration_update', reasoning:{experimental:{persistent:{deadline:'24h'}}}, tools:{add:[{definition:{type:'clock'}}]}};
  async function turn(on:boolean, id:string, tool = false) {
    enabled = on;
    if (id !== 'continued') messages.push({role:'user',content:id,timestamp:Date.now()});
    const output = [
      ...(on && id !== 'continued' ? [{type:'reasoning_deadline',deadline:'2099-01-01T00:00:00Z',reason:'updated'}] : []),
      tool ? {type:'function_call',id:'fc_a',call_id:'call_a',name:'ping',arguments:'{}'} :
        {type:'message',id:'msg_'+id,role:'assistant',status:'completed',phase:'final_answer',content:[{type:'output_text',text:id}]},
    ];
    const requests: Record<string,any>[] = [];
    const fakeFetch: typeof fetch = async (_,init) => {
      requests.push(JSON.parse(String(init?.body)));
      return sseResponse([{type:'response.completed',response:{id,model:astra.id,status:'completed',output,usage:{input_tokens:10,output_tokens:2,total_tokens:12}}}]);
    };
    const stream = provider.streamSimple(astra,{messages} as never,{apiKey:OPENAI_GATEWAY_API_KEY_PLACEHOLDER,reasoning:'high',fetch:fakeFetch} as never);
    for await (const ev of stream) if (ev.type === 'error') assert.fail(ev.error.errorMessage);
    assert.equal(requests.length,1);
    messages.push({role:'assistant',usage:{totalTokens:12,input:10,output:2,cacheRead:0,cacheWrite:0},api:astra.api,provider:astra.provider,model:astra.id,responseId:id,stopReason:tool?'toolUse':'stop',timestamp:Date.now(),
      content:tool?[{type:'toolCall',id:'call_a|fc_a',name:'ping',arguments:{}}]:[{type:'text',text:id}]});
    return requests[0];
  }
  const first = await turn(false,'first');
  const activated = await turn(true,'activated',true);
  assert.equal(activated.reasoning,undefined);
  assert.ok(!activated.tools?.some((t:any)=>t.type==='clock'));
  assert.deepEqual(activated.input.at(-1),update);
  assert.equal(activated.input.filter((i:any)=>i.type==='configuration_update').length,1);
  messages.push({role:'toolResult',toolName:'ping',toolCallId:'call_a|fc_a',content:[{type:'text',text:'ok'}],isError:false,timestamp:Date.now()});
  const continued = await turn(true,'continued');
  assert.equal(continued.reasoning,undefined);
  assert.ok(!continued.tools?.some((t:any)=>t.type==='clock'));
  assert.equal(continued.input.at(-1).type,'function_call_output');
  assert.equal(continued.input.filter((i:any)=>i.reasoning?.experimental).length,1);
  assert.deepEqual(continued.input[continued.input.findIndex((i:any)=>i.type==='reasoning_deadline')-1],update);
  const off = await turn(false,'off');
  assert.deepEqual(off.reasoning,first.reasoning);
  assert.ok(!off.tools?.some((t:any)=>t.type==='clock'));
  assert.ok(!off.input.some((i:any)=>i.reasoning?.experimental));
  const again = await turn(true,'again');
  assert.equal(again.reasoning,undefined);
  assert.ok(!again.tools?.some((t:any)=>t.type==='clock'));
  assert.deepEqual(again.input.at(-1),update);
  assert.equal(again.input.filter((i:any)=>i.reasoning?.experimental).length,2);
});
