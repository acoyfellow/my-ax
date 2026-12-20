type Sink = { submitVoice?:(text:string,id:string,layers?:string[])=>Promise<{operationId:string;accepted:boolean}>; submit(text: string, id: string): Promise<{operationId:string; accepted:boolean}> };
export async function admitVoice<T extends Sink>(chat:T, reopen:()=>Promise<T>, text:string, operationId:string = `voice-${crypto.randomUUID()}`,layers?:string[]) {
  let retry = false;
  let receipt;
  try { receipt = await (chat.submitVoice ? chat.submitVoice(text,operationId,layers) : chat.submit(text,operationId)); }
  catch {
    retry = true;
    chat = await reopen();
    receipt = await (chat.submitVoice ? chat.submitVoice(text,operationId,layers) : chat.submit(text,operationId));
  }
  if (receipt.operationId !== operationId || !(receipt.accepted === true || (retry && receipt.accepted === false))) {
    throw new Error('Voice admission not confirmed');
  }
  return { chat, operationId };
}
