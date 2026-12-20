// personal_app ambient API: import { kv, db, html, json, meta } from "myax:app"
// Generated mirror of src/tsrs-preflight-decls.ts (MYAX_APP_DTS). Do not edit by hand.
declare module "myax:app" {
  export interface Kv {
    get<T = any>(key: string): Promise<T | null>;
    put(key: string, value: unknown): Promise<void>;
    delete(key: string): Promise<void>;
    list(prefix?: string): Promise<string[]>;
    all(): Promise<Record<string, any>>;
  }
  export interface Doc { id: string; createdAt: string; updatedAt: string; [field: string]: any }
  export interface Collection {
    list(): Promise<Doc[]>;
    get(id: string): Promise<Doc | null>;
    insert(doc: { id?: string; [field: string]: any }): Promise<Doc>;
    update(id: string, patch: { [field: string]: any }): Promise<Doc | null>;
    remove(id: string): Promise<boolean>;
  }
  export interface Db { collection(name: string): Collection }
  export interface Meta {
    readonly slug: string;
    readonly title: string;
    readonly basePath: string;
    readonly appPath: string;
    readonly origin?: string;
  }
  export interface AppEnv { kv: Kv; db: Db; html: typeof html; json: typeof json; meta: Meta }
  export type FetchHandler = (request: Request, env: AppEnv, ctx?: unknown) => Response | Promise<Response>;
  export type AppModule = FetchHandler | { fetch: FetchHandler };
  export const kv: Kv;
  export const db: Db;
  export const meta: Meta;
  export function collection(name: string): Collection;
  export function html(markup: string, init?: ResponseInit): Response;
  export function json(data: unknown, init?: ResponseInit): Response;
}
