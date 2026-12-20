export const contactLines = ['Hey, how’s it going?', 'Yes, I can hear you.', 'I’m here. What’s up?'] as const;
export function contactReply(text:string) {
  const key=text.toLowerCase().replace(/[’']/g,'').replace(/[,.!?\s]+/g,' ').trim();
  if (/^(?:(?:hey|hi|hello|yo)(?: blue)? )?(?:can you hear me(?: now)?|do you hear me)$/.test(key)) return contactLines[1];
  if (/^(?:hi|hey|hello|yo)(?: blue)?$/.test(key)) return contactLines[0];
  if (/^(?:(?:hey|hi|hello|yo)(?: blue)? )?(?:whats up|are you there)$/.test(key)) return contactLines[2];
}
