import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";

// Tear #5: Artifact preview caching & ETag / ?v=<sourceHash> invalidation under concurrency.
type Act =
  | { op: "update"; version: number }
  | { op: "preview"; ifNoneMatch?: string; v?: string }
  | { op: "delete" };

type Reply = {
  status: 200 | 304 | 404;
  etag?: string;
  cacheControl?: string;
  bodyVersion?: number;
  r2Reads: number;
};

interface Snap {
  deleted: boolean;
  currentHash: string | null;
  totalR2Reads: number;
}

class ArtifactCacheStore {
  deleted = false;
  version = 1;
  r2Reads = 0;

  hashFor(v: number) {
    return `hash_v${v}`;
  }

  async handle(a: Act): Promise<Reply> {
    if (a.op === "update") {
      await Promise.resolve();
      if (!this.deleted) this.version = a.version;
      return { status: 200, etag: `"${this.hashFor(this.version)}"`, r2Reads: 0 };
    }
    if (a.op === "delete") {
      await Promise.resolve();
      this.deleted = true;
      return { status: 200, r2Reads: 0 };
    }
    // Mirrors src/routes/artifacts.ts: D1 metadata lookup first -> 304 skips R2!
    if (this.deleted) return { status: 404, r2Reads: 0 };
    const sourceHash = this.hashFor(this.version);
    const etag = `"${sourceHash}"`;
    const isImmutable = Boolean(a.v && a.v === sourceHash);
    const cacheControl = isImmutable ? "private, max-age=31536000, immutable" : "private, no-cache";
    if (a.ifNoneMatch === etag) {
      return { status: 304, etag, cacheControl, r2Reads: 0 };
    }
    const before = this.r2Reads;
    await Promise.resolve();
    this.r2Reads += 1;
    return { status: 200, etag, cacheControl, bodyVersion: this.version, r2Reads: this.r2Reads - before };
  }

  observe(): Snap {
    return {
      deleted: this.deleted,
      currentHash: this.deleted ? null : this.hashFor(this.version),
      totalR2Reads: this.r2Reads,
    };
  }
}

const cache = host<ArtifactCacheStore, Act, Reply, Snap>({
  open: () => new ArtifactCacheStore(),
  act: (app, a) => app.handle(a),
  observe: (app) => app.observe(),
});

export default test<Act, { nextVersion: number; lastEtag: string | null }, { cache: typeof cache }>({
  id: "artifact-cache",
  maxSteps: 14,
  concurrency: 2,
  hosts: { cache },
  state: () => ({ nextVersion: 2, lastEtag: '"hash_v1"' }),
  choices(w): Choice<Act>[] {
    const curHash = w.state.lastEtag?.replaceAll('"', "") ?? "hash_v1";
    return [
      choice({ op: "update", version: w.state.nextVersion }, 2),
      choice({ op: "preview", ifNoneMatch: w.state.lastEtag ?? undefined }, 2),
      choice({ op: "preview", v: curHash }, 2),
      choice({ op: "preview", v: "stale_hash" }),
      choice({ op: "delete" }, 1),
    ];
  },
  act(w, a) {
    if (a.op === "update") w.state.nextVersion += 1;
    w.hosts.cache.send(a);
  },
  reply(w, sent, rawReply) {
    const reply = rawReply as Reply;
    if (sent.action.op === "preview") {
      if (reply.status === 304) {
        expect(reply.r2Reads, "304-skips-r2").toEqual(0);
      }
      if (reply.status === 200 && sent.action.v === "stale_hash") {
        assert(
          !reply.cacheControl?.includes("immutable"),
          "stale-v-never-immutable",
          `stale ?v= received immutable header: ${reply.cacheControl}`,
        );
      }
    }
    if (reply.etag) w.state.lastEtag = reply.etag;
  },
  check(w) {
    const snap = w.snapshots.cache;
    if (snap.deleted) {
      expect(snap.currentHash, "deleted-has-no-hash").toEqual(null);
    }
  },
});
