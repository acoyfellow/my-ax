import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildPopupFeaturesForScreen,
  cardPopOutTarget,
  listExternalScreens,
} from "./card-popout";
import { defaultCanvasCardSize } from "../canvas-board";

describe("card-popout", () => {
  it("resolves live pop-out targets with widget sandboxing and first-party replay/computer unsandboxed", () => {
    assert.deepEqual(
      cardPopOutTarget({
        id: "widget:w1",
        kind: "widget",
        title: "Chart",
        artifactId: "w1",
        size: defaultCanvasCardSize("widget"),
      }),
      { src: "/api/artifacts/w1/preview?inline=1", sandbox: "allow-scripts" },
    );
    assert.deepEqual(
      cardPopOutTarget({
        id: "browser:desk",
        kind: "browser",
        title: "Browser (desk)",
        computerId: "desk",
        url: "https://cloudflare.com",
        size: defaultCanvasCardSize("browser"),
      }),
      { src: "/api/computers/desk/screen/?mode=browser&url=https%3A%2F%2Fcloudflare.com%2F", sandbox: null },
    );
    assert.deepEqual(
      cardPopOutTarget({
        id: "browser:rec1",
        kind: "browser",
        title: "Replay",
        recordingId: "rec1",
        size: defaultCanvasCardSize("browser"),
      }),
      { src: "/browser/replay/rec1?embed=1", sandbox: null },
    );
    assert.deepEqual(
      cardPopOutTarget({
        id: "computer:desk",
        kind: "computer",
        title: "desk",
        computerId: "desk",
        size: defaultCanvasCardSize("computer"),
      }),
      { src: "/api/computers/desk/screen/", sandbox: null },
    );
    assert.equal(
      cardPopOutTarget({
        id: "terminal:1",
        kind: "terminal",
        title: "Terminal 1",
        size: defaultCanvasCardSize("terminal"),
      }),
      null,
    );
  });

  it("centers pop-out windows on secondary monitors from Window Management API", async () => {
    const screens = await listExternalScreens({
      async getScreenDetails() {
        return {
          screens: [
            { label: "Built-in", availLeft: 0, availTop: 0, availWidth: 1512, availHeight: 982, isPrimary: true },
            { label: "Studio Display", availLeft: 1512, availTop: 0, availWidth: 2560, availHeight: 1440, isPrimary: false },
          ],
        };
      },
    });
    assert.equal(screens.length, 2);
    assert.equal(screens[1]?.label, "Studio Display");
    assert.equal(
      buildPopupFeaturesForScreen(screens[1]!, 800, 600),
      "popup=yes,width=800,height=600,left=2392,top=420",
    );
  });
});
