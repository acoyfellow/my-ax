export function replyPromptStripCosm(input: {
  prompt: string;
  options: Array<{ id: string; label: string; variant?: "primary" | "ghost" | "danger" }>;
  tone?: "default" | "danger";
}): string {
  const dotTone = input.tone === "danger" ? "bad" : "brand";
  const lines = [
    `col #strip card=true pad=10 gap=8`,
    `  row #strip_head gap=8`,
    `    b #strip_dot "${input.tone === "danger" ? "Loop alert" : "Suggested"}" tone=${dotTone}`,
    `    t #strip_prompt "${input.prompt.replaceAll('"', '\\"')}" tone=fg`,
    `    btn #strip_dismiss "Dismiss" variant=ghost`,
    `  row #strip_actions gap=6`,
    ...input.options.map((opt) => `    btn #${opt.id} "${opt.label.replaceAll('"', '\\"')}" variant=${opt.variant ?? "ghost"}`),
    `    btn #strip_modify "Modify" variant=ghost`,
  ];
  return lines.join("\n");
}

export function checkInCosm(input: {
  summary: string;
  checkedAt: string;
  version: string;
  bucketLabel: string;
  bucketTotal: number;
  tone: "good" | "warn" | "bad";
}): string {
  return [
    `col #checkin card=true pad=14 gap=10`,
    `  row #ci_head gap=8`,
    `    h #ci_title "Check-in"`,
    `    b #ci_status "${input.bucketTotal > 0 ? `${input.bucketTotal} ${input.bucketLabel}` : "All clear"}" tone=${input.tone}`,
    `    btn #ci_refresh "Refresh" variant=ghost`,
    `  t #ci_summary "${input.summary.replaceAll('"', '\\"')}" tone=mut`,
    `  hr #ci_rule`,
    `  row #ci_meta gap=12`,
    `    m #ci_time label="Checked" value="${input.checkedAt}"`,
    `    m #ci_ver label="Version" value="${input.version}"`,
  ].join("\n");
}
