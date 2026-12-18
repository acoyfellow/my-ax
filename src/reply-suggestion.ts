export function replyAction(event: KeyboardEvent, suggestion: string): "accept" | "dismiss" | null {
  if (!suggestion || event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return null;
  if (event.key === "Tab") return "accept";
  return event.key === "Escape" ? "dismiss" : null;
}

interface Turn {
  role: string;
  text: string;
}

export function suggestReply(turns: readonly Turn[], style?: "short" | "next-step" | "off" | "semantic"): string {
  if (style === "off") return "";
  const draft = predictReply(turns);
  if (style !== "short") return draft;
  if (draft.startsWith("diagnose")) return "why did it fail?";
  if (draft.startsWith("run the tests")) return "run the tests";
  if (draft.startsWith("compare")) return "compare with baseline";
  if (draft.startsWith("show me")) return "show the screenshot";
  return draft;
}

function predictReply(turns: readonly Turn[]): string {
  const last = turns.at(-1);
  if (last?.role !== "assistant" || !turns.some(turn => turn.role === "user" && turn.text.trim())) return "";
  const text = last.text;
  const request = [...turns].reverse().find(turn => turn.role === "user")?.text.trim();
  if (!request || /merge|push|ship/i.test(text)) return "";
  if (/\b(no|never|avoid|skip|without|not|only|stop|wait|hold|don't|don’t)\b/i.test(request)) return "";
  const unresolved = /(?:not investigated|haven't investigated|still unresolved)[.!\s]*$/i.test(text);
  const outcome = unresolved ? text : text.split(/[.!?\n]+/).filter(line => line.trim()).at(-1) ?? "";
  if (/approv|permission|confirm|deploy|credential|password|secret|api.key|token|authorize|delete|publish/i.test(text)) return "";
  if (/\b(build|test[s]?|typecheck|compilation) (failed|failing)\b/i.test(outcome)) return "diagnose the failure and show me why";
  if (/\btests? (?:were |have )?not (?:been )?run\b|haven't run (?:the )?tests/i.test(outcome)) return "run the tests and report any failures";
  if (!/\b(fixed|updated|implemented|built|completed)\b/i.test(text) || /\?|blocked|unable|cannot|pending/i.test(text)) return "";
  const outstanding = [
    [/\bscreenshots?\b/i, /screenshot|\.png|\.jpg/i, "show me the screenshot"],
    [/\bcompare\b.*\bbaseline\b/i, /baseline|comparison/i, "compare this against the baseline"],
    [/\brun (the )?tests\b/i, /test|verified|coverage/i, "run the tests and report any failures"],
  ] as const;
  const matches = outstanding.filter(([asked, answered]) => asked.test(request) && !answered.test(text));
  return matches.length === 1 ? matches[0][2] : "";
}
