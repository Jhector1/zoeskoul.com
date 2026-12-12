/** Durable journal ordinal, not a product quota. The unique owner/day/slot
 * constraint and caller transaction serialize competing claims. Never recycle
 * an occupied ordinal; all historical claims remain auditable. */
export function nextMediaJournalSlot(slots:readonly Readonly<{dailySlot:number}>[]):number {
  let maximum=0;
  for(const {dailySlot} of slots){
    if(!Number.isInteger(dailySlot)||dailySlot<1||dailySlot>2147483647)throw Error("MEDIA_JOURNAL_SLOT_INVALID");
    maximum=Math.max(maximum,dailySlot);
  }
  if(maximum===2147483647)throw Error("MEDIA_JOURNAL_SLOT_EXHAUSTED");
  return maximum+1;
}
