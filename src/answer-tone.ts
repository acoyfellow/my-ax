// answer-tone.ts: which button in a yes/no question is the yes and which is the no.

export type AnswerTone = "yes" | "no";

const YES = /^(yes|approve|allow|accept|confirm)\b/i;
const NO = /^(no|reject|deny|decline|hold off|don['’]?t)\b/i;

function toneOf(label: string): AnswerTone | undefined {
  const text = label.trim();
  return NO.test(text) ? "no" : YES.test(text) ? "yes" : undefined;
}

/** Green/red only when the options really are a yes/no pair, so an ordinary
 *  choice such as "No padding" next to "Wide" keeps the normal style. */
export function answerTones(labels: readonly string[]): (AnswerTone | undefined)[] {
  const tones = labels.map(toneOf);
  return tones.includes("yes") && tones.includes("no") ? tones : labels.map(() => undefined);
}
