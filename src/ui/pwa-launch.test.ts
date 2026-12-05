import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatShareDraft,
  installLaunchQueueConsumer,
  installWidgetPwa,
  parseShareTargetQuery,
  stripShareQueryFromUrl,
} from "./pwa-launch";

describe("pwa-launch", () => {
  it("parses OS share_target query params into a clean composer draft", () => {
    assert.equal(parseShareTargetQuery(""), null);
    assert.equal(parseShareTargetQuery("?action=new"), null);

    const parsed = parseShareTargetQuery(
      "?action=share&title=Cloudflare+Docs&text=Check+this+spec&url=https%3A%2F%2Fdevelopers.cloudflare.com",
    );
    assert.deepEqual(parsed, {
      title: "Cloudflare Docs",
      text: "Check this spec",
      url: "https://developers.cloudflare.com",
    });
    assert.equal(
      formatShareDraft(parsed!),
      "Cloudflare Docs\n\nCheck this spec\n\nhttps://developers.cloudflare.com",
    );
    assert.equal(
      stripShareQueryFromUrl("https://my.ax.example/?action=share&title=Hi&keep=1#top"),
      "/?keep=1#top",
    );
  });

  it("consumes window.launchQueue file handles and delivers File objects", async () => {
    const consumers: Array<(params: { files?: Array<{ getFile(): Promise<File> }> }) => Promise<void> | void> = [];
    const received: File[][] = [];
    const ok = installLaunchQueueConsumer(
      {
        launchQueue: {
          setConsumer(fn) {
            consumers.push(fn);
          },
        },
      },
      (files) => received.push(files),
    );
    assert.equal(ok, true);
    assert.equal(consumers.length, 1);

    const mockFile = { name: "trace.har", size: 42 } as unknown as File;
    await consumers[0]!({ files: [{ getFile: async () => mockFile }] });
    assert.equal(received.length, 1);
    assert.equal(received[0]?.[0]?.name, "trace.har");
  });

  it("uses navigator.install when available and falls back to opening /apps/:id otherwise", async () => {
    const calls: Array<[string | undefined, string | undefined]> = [];
    const res1 = await installWidgetPwa(
      "art-123",
      "https://my.ax.example",
      {
        async install(url, id) {
          calls.push([url, id]);
        },
      },
      () => {
        throw new Error("should not fallback");
      },
    );
    assert.equal(res1, "installed");
    assert.deepEqual(calls, [["https://my.ax.example/apps/art-123", "/apps/art-123"]]);

    const opened: string[] = [];
    const res2 = await installWidgetPwa("art-123", "https://my.ax.example", {}, (url) => opened.push(url));
    assert.equal(res2, "fallback");
    assert.deepEqual(opened, ["/apps/art-123"]);
  });
});
