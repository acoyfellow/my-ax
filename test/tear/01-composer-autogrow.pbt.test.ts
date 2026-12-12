import assert from "node:assert/strict";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import { shouldStayMultiline } from "../../src/ui/composer-layout";

// Tear #1: Composer layout hysteresis — typing never oscillates or drops multiline on newlines.
propTest(
  "shouldStayMultiline always stays true whenever text contains a newline",
  property(
    gen.string({ maxLength: 20 }),
    gen.string({ maxLength: 20 }),
    gen.constantFrom(true, false),
    gen.int({ min: 16, max: 40 }),
    (a, b, currentlyMultiline, singleLineHeight) => {
      const text = `${a}\n${b}`;
      const res = shouldStayMultiline({
        text,
        currentlyMultiline,
        scrollHeight: singleLineHeight,
        singleLineHeight,
        measuredTextWidthPx: null,
        singleLineSlotWidthPx: 300,
      });
      assert.equal(res, true);
    },
  ),
);

propTest(
  "shouldStayMultiline always collapses to single-line when text is empty",
  property(
    gen.constantFrom(true, false),
    gen.int({ min: 18, max: 40 }),
    (currentlyMultiline, singleLineHeight) => {
      const res = shouldStayMultiline({
        text: "",
        currentlyMultiline,
        scrollHeight: singleLineHeight,
        singleLineHeight,
        measuredTextWidthPx: 0,
        singleLineSlotWidthPx: 300,
      });
      assert.equal(res, false);
    },
  ),
);

propTest(
  "shouldStayMultiline is monotonic with measured single-line text width (no flip-flop)",
  property(
    gen.int({ min: 100, max: 500 }),
    gen.int({ min: 1, max: 600 }),
    gen.int({ min: 1, max: 200 }),
    (slotW, baseW, deltaW) => {
      const text = "x".repeat(12);
      const first = shouldStayMultiline({
        text,
        currentlyMultiline: false,
        scrollHeight: 24,
        singleLineHeight: 24,
        measuredTextWidthPx: baseW,
        singleLineSlotWidthPx: slotW,
      });
      const wider = shouldStayMultiline({
        text: text + "y",
        currentlyMultiline: first,
        scrollHeight: 24,
        singleLineHeight: 24,
        measuredTextWidthPx: baseW + deltaW,
        singleLineSlotWidthPx: slotW,
      });
      if (first) assert.equal(wider, true, "once wrapped, wider text must stay wrapped");
    },
  ),
);
