import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  composerPlaceholder,
  deriveComposerVisualState,
  derivePrimaryAction,
  effectiveComposerSizingText,
  shouldStayMultiline,
} from "./composer-layout";

describe("composer-layout", () => {
  it("classifies empty, single-line, and multiline composer states", () => {
    assert.equal(
      deriveComposerVisualState({ text: "", wrapped: false, hasAttachments: false, hasFiles: false, cameraOn: false }),
      "empty",
    );
    assert.equal(
      deriveComposerVisualState({ text: "   ", wrapped: false, hasAttachments: false, hasFiles: false, cameraOn: false }),
      "empty",
    );
    assert.equal(
      deriveComposerVisualState({ text: "hello", wrapped: false, hasAttachments: false, hasFiles: false, cameraOn: false }),
      "single",
    );
    assert.equal(
      deriveComposerVisualState({ text: "line 1\nline 2", wrapped: false, hasAttachments: false, hasFiles: false, cameraOn: false }),
      "multiline",
    );
    assert.equal(
      deriveComposerVisualState({ text: "wrapped text", wrapped: true, hasAttachments: false, hasFiles: false, cameraOn: false }),
      "multiline",
    );
    assert.equal(
      deriveComposerVisualState({ text: "", wrapped: false, hasAttachments: true, hasFiles: false, cameraOn: false }),
      "multiline",
    );
  });

  it("derives primary button action for empty voice, single/multi send, running stop, and offline retry", () => {
    assert.equal(
      derivePrimaryAction({ conn: "live", sendStatus: "idle", composerEmptyIdle: true, voiceActive: false }),
      "voice",
    );
    assert.equal(
      derivePrimaryAction({ conn: "live", sendStatus: "idle", composerEmptyIdle: false, voiceActive: false }),
      "send",
    );
    assert.equal(
      derivePrimaryAction({ conn: "live", sendStatus: "running", composerEmptyIdle: false, voiceActive: false }),
      "stop",
    );
    assert.equal(
      derivePrimaryAction({ conn: "live", sendStatus: "thinking", composerEmptyIdle: true, voiceActive: false }),
      "stop",
    );
    assert.equal(
      derivePrimaryAction({ conn: "offline", sendStatus: "offline", composerEmptyIdle: true, voiceActive: false }),
      "retry",
    );
    assert.equal(
      derivePrimaryAction({ conn: "reconnecting", sendStatus: "idle", composerEmptyIdle: true, voiceActive: false }),
      "disabled",
    );
    assert.equal(
      derivePrimaryAction({ conn: "live", sendStatus: "idle", composerEmptyIdle: true, voiceActive: false, voiceError: "Speech recognition connection was lost.", voiceErrorRetryable: true }),
      "retry",
    );
    assert.equal(
      derivePrimaryAction({ conn: "live", sendStatus: "idle", composerEmptyIdle: true, voiceActive: false, voiceError: "Microphone permission denied.", voiceErrorRetryable: false }),
      "error-disabled",
    );
    assert.equal(
      derivePrimaryAction({ conn: "live", sendStatus: "idle", composerEmptyIdle: false, voiceActive: true }),
      "voice",
    );
  });

  it("avoids wrap-edge flicker with single-line width hysteresis", () => {
    assert.equal(
      shouldStayMultiline({
        text: "hello world",
        currentlyMultiline: false,
        scrollHeight: 24,
        singleLineHeight: 24,
        measuredTextWidthPx: 90,
        singleLineSlotWidthPx: 300,
      }),
      false,
    );
    assert.equal(
      shouldStayMultiline({
        text: "a long line that wrapped to two rows",
        currentlyMultiline: false,
        scrollHeight: 46,
        singleLineHeight: 24,
        measuredTextWidthPx: 310,
        singleLineSlotWidthPx: 300,
      }),
      true,
    );
    assert.equal(
      shouldStayMultiline({
        text: "still close to wrap edge",
        currentlyMultiline: true,
        scrollHeight: 24,
        singleLineHeight: 24,
        measuredTextWidthPx: 292,
        singleLineSlotWidthPx: 300,
      }),
      true,
    );
    assert.equal(
      shouldStayMultiline({
        text: "short again",
        currentlyMultiline: true,
        scrollHeight: 24,
        singleLineHeight: 24,
        measuredTextWidthPx: 120,
        singleLineSlotWidthPx: 300,
      }),
      false,
    );
    assert.equal(
      shouldStayMultiline({
        text: "",
        currentlyMultiline: true,
        scrollHeight: 24,
        singleLineHeight: 24,
        measuredTextWidthPx: 0,
        singleLineSlotWidthPx: 300,
      }),
      false,
    );
  });

  it("formats placeholder with agent name", () => {
    assert.equal(composerPlaceholder(), "Message My AX");
    assert.equal(composerPlaceholder("  "), "Message My AX");
    assert.equal(composerPlaceholder("Atlas"), "Message Atlas");
  });

  it("grows for wrapped placeholder suggestions when composer input is empty", () => {
    const placeholder = "Which machine is the Air connected to?   ⇥ Tab";
    const sizingText = effectiveComposerSizingText("", placeholder);
    assert.equal(sizingText, placeholder);
    assert.equal(
      shouldStayMultiline({
        text: sizingText,
        currentlyMultiline: false,
        scrollHeight: 48,
        singleLineHeight: 24,
        measuredTextWidthPx: 340,
        singleLineSlotWidthPx: 260,
      }),
      true,
    );
    assert.equal(
      deriveComposerVisualState({ text: "", wrapped: true, hasAttachments: false, hasFiles: false, cameraOn: false }),
      "multiline",
    );
    assert.equal(effectiveComposerSizingText("hi", placeholder), "hi");
  });
});
