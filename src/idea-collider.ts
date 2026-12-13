interface Source {
  id: string;
  name: string;
  status: string;
  triage: string;
  files: number;
  receipts: number;
  checkpoints: number;
  outcome: string | null;
}

const experiments = [
  {
    metric: 'Cost in USD',
    lower: true,
    from: /\b(cost tracking|spend monitor|cost audit)\b/i,
    to: /\b(routing|model router|dispatch)\b/i,
    hypothesis: 'Could cost-aware routing lower spend without losing correct answers?',
    disproof: 'Replay the same labeled requests on both routes. Reject if total cost does not fall or a previously correct answer fails.',
  },
  {
    metric: 'Known regressions caught',
    lower: false,
    from: /\b(transcript replay|conversation playback)\b/i,
    to: /\b(test generation|generated tests)\b/i,
    hypothesis: 'Could replaying prior conversations produce tests that catch missed regressions?',
    disproof: 'Run both suites on the same known failures and clean build. Reject if no additional failure is caught or a clean run fails.',
  },
  {
    metric: 'Known keyboard traps detected',
    lower: false,
    from: /\b(ui rendering|component preview)\b/i,
    to: /\b(accessibility audit|a11y audit)\b/i,
    hypothesis: 'Could auditing rendered previews catch keyboard traps before release?',
    disproof: 'Compare with static checks on the same fixtures. Reject if no additional known trap is detected or a clean control is flagged.',
  },
];

export function collide(rows: readonly Source[]) {
  const candidates = rows.filter(row => row.status !== 'archived' && row.triage !== 'dismissed' && row.outcome !== 'blocked' && row.outcome !== 'error' && (row.files > 0 || row.checkpoints > 0 || row.receipts > 0));
  const weight = (row: Source) => Number(row.triage === 'saved') * 4 + Number(row.checkpoints > 0) * 2 + Number(row.receipts > 0);
  candidates.sort((a,b) => weight(b) - weight(a) || a.id.localeCompare(b.id));
  const used = new Set<string>();
  return experiments.flatMap(({from,to,hypothesis,disproof,metric,lower}) => {
    const left = candidates.find(row => from.test(row.name) && !to.test(row.name));
    const right = candidates.find(row => row.id !== left?.id && to.test(row.name) && !from.test(row.name));
    if (!left || !right) return [];
    const key = JSON.stringify([left.id,right.id].sort());
    if (used.has(key)) return [];
    used.add(key);
    return [{left,right,hypothesis,disproof,metric,lower}];
  });
}
