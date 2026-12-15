type Sink = { submit(text: string, id: string): Promise<{operationId:string; accepted:boolean}> };
export async function admitVoice<T extends Sink>(chat:T, reopen:()=>Promise<T>, text:string) {
  const operationId = `voice-${crypto.randomUUID()}`;
  let retry = false;
  let receipt;
  try { receipt = await chat.submit(text, operationId); }
  catch {
    retry = true;
    chat = await reopen();
    receipt = await chat.submit(text, operationId);
  }
  if (receipt.operationId !== operationId || !(receipt.accepted === true || (retry && receipt.accepted === false))) {
    throw new Error('Voice admission not confirmed');
  }
  return { chat, operationId };
}
