import type {ZoeChatActivity} from "./zoeChatActivity";
/** Display uses the existing version-scoped transcript. Activity is never a model turn. */
export type ZoeChatTurn = Readonly<{
  role: "user" | "assistant";
  text: string;
  clientTurnId?: string;
  /** Server-owned conversation bucket; not proof of a successful edit. */
  savedVersion?: number;
  activity?: ZoeChatActivity;
}>;

export function makeZoeChatTurn(role: ZoeChatTurn["role"], text: string): ZoeChatTurn {
  return {role, text};
}
