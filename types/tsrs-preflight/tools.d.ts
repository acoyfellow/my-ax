// work_code ambient API: async ({ workspace, machine, page, codemode }) => { ... }
// Generated mirror of src/tsrs-preflight-decls.ts (WORK_CODE_TOOLS_DTS). Do not edit by hand.
declare namespace MyAx {
  type CommandInput = string | { command: string; cwd?: string; timeoutMs?: number };
  interface Workspace {
    read(input: { path: string }): Promise<{ path: string; content: string }>;
    write(input: { path: string; content: string }): Promise<{ path: string; written: boolean; durable: boolean }>;
    list(input?: { path?: string; recursive?: boolean; includeHidden?: boolean }): Promise<any>;
    search(input: { query: string; path?: string; timeoutMs?: number }): Promise<any>;
    exec(input: CommandInput): Promise<any>;
    process_start(input: CommandInput): Promise<any>;
    process_status(input: { processId: string }): Promise<any>;
    process_logs(input: { processId: string }): Promise<any>;
    process_cancel(input: { processId: string; signal?: string }): Promise<{ cancelled: boolean }>;
    run_code(input: { code: string; language?: "javascript" | "typescript"; timeoutMs?: number }): Promise<any>;
    preview_open(input: { port: number }): Promise<any>;
    preview_list(input?: {}): Promise<any>;
    preview_close(input: { port: number }): Promise<{ closed: boolean; port: number }>;
    observe(input?: { sessionId?: string; turns?: number; recent?: boolean; kind?: string; sinceMinutes?: number }): Promise<any>;
    script_run?(input: { source: string }): Promise<any>;
    script_inspect?(input: { id: string }): Promise<any>;
  }
  /** Machine methods come from the paired machine's live catalog (work_search). */
  type Machine = { readonly [method: string]: (input?: any) => Promise<any> };
  type PageInput = { readonly [key: string]: unknown };
  interface Page {
    listSessions(input?: PageInput): Promise<any>;
    listNotifications(input?: PageInput): Promise<any>;
    readHealth(input?: PageInput): Promise<any>;
    readVersion(input?: PageInput): Promise<any>;
    readTranscriptTail(input?: PageInput): Promise<any>;
    readViewport(input?: PageInput): Promise<any>;
    setViewportDebug(input?: PageInput): Promise<any>;
    switchSession(input?: PageInput): Promise<any>;
    openSettings(input?: PageInput): Promise<any>;
    openAgentSettings(input?: PageInput): Promise<any>;
    getAgentSettings(input?: PageInput): Promise<any>;
    updateAgentSettings(input?: PageInput): Promise<any>;
    getVoiceSettings(input?: PageInput): Promise<any>;
    setVoiceSettings(input?: PageInput): Promise<any>;
    readDiagnostics(input?: PageInput): Promise<any>;
    openAttention(input?: PageInput): Promise<any>;
    openSessions(input?: PageInput): Promise<any>;
    openTerminal(input?: PageInput): Promise<any>;
    notify(input?: PageInput): Promise<any>;
    reload(input?: PageInput): Promise<any>;
    navigate(input?: PageInput): Promise<any>;
    getLocation(input?: PageInput): Promise<any>;
    listArtifactTools(input?: PageInput): Promise<any>;
    invokeArtifactTool(input?: PageInput): Promise<any>;
    openDesk(input?: PageInput): Promise<any>;
    applyDeskBoard(input?: PageInput): Promise<any>;
    deskRead(input?: PageInput): Promise<any>;
    deskWrite(input?: PageInput): Promise<any>;
    sendToSession(input?: PageInput): Promise<any>;
  }
  interface Codemode {
    search(query?: string | { query?: string }): Promise<any>;
    describe(name: string | { name: string }): Promise<any>;
    run(name: string, input?: unknown): Promise<any>;
  }
  interface WorkCodeContext {
    workspace: Workspace;
    machine: Machine | undefined;
    page: Page | undefined;
    codemode: Codemode;
  }
  type WorkCodeFunction = (ctx: WorkCodeContext) => unknown;
}
declare var workspace: MyAx.Workspace;
declare var machine: MyAx.Machine | undefined;
declare var page: MyAx.Page | undefined;
declare var codemode: MyAx.Codemode;
declare var ctx: MyAx.WorkCodeContext;
