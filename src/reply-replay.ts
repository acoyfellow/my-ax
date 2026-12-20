import { suggestReply } from './reply-suggestion';

type Message = { role: string; text: string };

function distance(a: string, b: string): number {
  const row = Array.from({length: b.length + 1}, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const previous = row[j];
      row[j] = Math.min(previous + 1, row[j-1] + 1, diagonal + Number(a[i-1] !== b[j-1]));
      diagonal = previous;
    }
  }
  return row[b.length];
}

export function replayReplies(history: readonly Message[]) {
  const turns = history.slice(-100);
  const score = { opportunities: 0, suggested: 0, standard: 0, short: 0 };
  for (let i = 2; i < turns.length; i++) {
    if (turns[i].role !== 'user' || turns[i-1].role !== 'assistant') continue;
    const actual = turns[i].text.trim();
    if (!actual || actual.length > 180) continue;
    score.opportunities++;
    const prefix = turns.slice(Math.max(0,i-6),i);
    const standard = suggestReply(prefix);
    if (!standard) continue;
    score.suggested++;
    for (const style of ['standard','short'] as const) {
      const draft = style === 'short' ? suggestReply(prefix,'short') : standard;
      score[style] += Math.max(0,actual.length - distance(draft,actual) - 1);
    }
  }
  return score;
}
