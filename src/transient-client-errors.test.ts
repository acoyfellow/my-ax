import assert from "node:assert/strict";
import test from "node:test";
import { isTransientClientError } from "./transient-client-errors";

test("transient disconnects, watchdog stops, and validation hints are filtered", () => {
  assert.equal(isTransientClientError("Voice mode: Connection lost. Reconnecting..."), true);
  assert.equal(isTransientClientError("Message not sent: reconnecting. Your draft is still in the composer — retry when the connection is live."), true);
  assert.equal(isTransientClientError("Sandbox operation files.writeFile was interrupted while the runtime connection was closing"), true);
  assert.equal(isTransientClientError("This turn stopped making progress, so My AX ended it. Send a message to continue."), true);
  assert.equal(isTransientClientError("Wait for the attachments to finish uploading"), true);
  assert.equal(isTransientClientError("ScreenRecording_12-19-2026 15-35-49_1.mp4 is larger than 25 MB"), true);
});

test("real failures are not transient", () => {
  assert.equal(isTransientClientError("Voice mode: microphone permission denied"), false);
  assert.equal(isTransientClientError("Could not create session: Load failed"), false);
  assert.equal(isTransientClientError("Unauthorized"), false);
});
