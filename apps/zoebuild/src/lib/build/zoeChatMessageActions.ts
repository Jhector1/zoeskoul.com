import type { ZoeChatTurn } from "./zoeChatTurns";
import {readZoeComposerImageAttachments,readZoeComposerFileAttachments} from "./zoeComposerImageAttachments";

export type ZoeChatDraft = Readonly<{ text: string; reattachMedia: boolean }>;

/** History stores text, not replayable media or a model operation identity. */
export function chatDraftForTurn(turns: readonly ZoeChatTurn[], index: number): ZoeChatDraft | null {
  if (!Number.isInteger(index) || index < 0 || index >= turns.length) return null;
  for (let i = index; i >= 0; i--) {
    const turn = turns[i];
    if (turn.role !== "user") continue;
    const attachments=readZoeComposerImageAttachments(turn.role,turn.text)??readZoeComposerFileAttachments(turn.role,turn.text);
    if(attachments)return attachments.text?{text:attachments.text,reattachMedia:true}:null;
    const suffix = / · [1-9]\d* attachment\(s\)$/.test(turn.text);
    const text = (suffix ? turn.text.replace(/ · [1-9]\d* attachment\(s\)$/, "") : turn.text).trim();
    // Media-only turns must be composed again, not sent as a text placeholder.
    if (!text || (suffix && text === "(media attached)")) return null;
    return { text, reattachMedia: suffix };
  }
  return null;
}
