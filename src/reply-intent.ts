import { suggestReply } from './reply-suggestion';

function plainText(entry: Record<string, unknown>, role: string) {
  const message = Array.isArray(entry.model) ? entry.model.at(-1) : null;
  if (message?.role !== role || (role === 'assistant' && message.stopReason !== 'stop')) return '';
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) return '';
  return message.content.map((part: {type?:string;text?:unknown}) => part?.type === 'text' && typeof part.text === 'string' ? part.text : '').join(' ').trim();
}

export function exchangeInput(entries: readonly Record<string, unknown>[]) {
  const last = entries.at(-1);
  if (!last || last.kind !== 'pi.assistant' || typeof last.id !== 'number') return null;
  for (const entry of entries.slice(-20).reverse()) {
    if (entry.kind === 'pi.reset' || entry.kind === 'pi.compaction') break;
    if (entry.kind !== 'pi.user' && entry.kind !== 'voice.user') continue;
    const input = intentInput(plainText(entry,'user'),plainText(last,'assistant'));
    return input && { input, id: last.id };
  }
  return null;
}

export const questions = {
  reply: {
    type: 'choice',
    instructions: "Choose the user's most likely outstanding request. Abstain for approval or uncertainty.",
    criteria: { visual: 'Requested screenshot missing', verify: 'Requested tests missing', none: 'No unmet request or approval' },
  },
};

export function intentInput(user: string, assistant: string) {
  if (!user.trim() || !assistant.trim() || user.length > 600 || assistant.length > 1800) return null;
  const state = `User: ${user} Agent: ${assistant}`;
  if (/secret|credential|password|api.key|token|bearer|https?:|@|[A-Za-z0-9_-]{32}|approv|deploy|permission|publish|merge|delete|authoriz|\b(push|ship|stop|skip|never|avoid|only|without|not|no|don't|don’t)\b/i.test(state)) return null;
  if (suggestReply([{ role: 'user', text:user }, { role:'assistant', text:assistant }])) return null;
  return {state, questions};
}

export function intentDraft(choice: unknown, confidence: unknown, short = false): string {
  if (typeof confidence !== 'number' || !(confidence >= 0.8 && confidence <= 1)) return '';
  if (choice === 'visual') return short ? 'show the screenshot' : 'show me the screenshot';
  if (choice === 'verify') return short ? 'run the tests' : 'run the tests and report any failures';
  return '';
}
