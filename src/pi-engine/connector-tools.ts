export type ConnectorRunner = {
  list(): Promise<
    Array<{
      name: string;
      serverId: string;
      toolName: string;
      description: string;
      inputSchema: unknown;
      meta?: Record<string, unknown>;
      annotations?: Record<string, unknown>;
    }>
  >;
  call(serverId: string, toolName: string, args: Record<string, unknown>, options?: { callId?: string }): Promise<string>;
  cancel?(callId: string): Promise<boolean>;
};
