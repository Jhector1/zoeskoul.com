/** Progress is a short human-readable update, never a tool payload. This
 * conservative display filter is not a secret scanner or a source validator.
 * Do not apply it to user messages, requested code, or authoritative results. */
export function publicZoeActivityText(value:unknown,max=800):string|undefined {
  if(typeof value!=="string")return undefined;
  const text=value.trim();
  if(!text||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text))return undefined;
  if(/```|~~~/.test(text)||/^(?:[\[{]|<\/?[A-Za-z][\w:-]*(?:\s|>|\/))/u.test(text))return undefined;
  if(/(?:^|[\s{,])(?:"|\\")?(?:kind|action|edits|patches|reads|content|publicUpdate)(?:"|\\")\s*:/u.test(text))return undefined;
  if(/(?:^|\n)\s*(?:import\s+(?:["\x27]|(?:type\s+)?[\w*{][^\n;]*\sfrom\s+["\x27])|export\s+(?:default\s+|const\s+|function\s+|class\s+|type\s+|interface\s+)|(?:const|let|var)\s+[\w$]+\s*[:=]|(?:async\s+)?function\s+[\w$]+\s*\(|CREATE\s+(?:TABLE|INDEX|SCHEMA)\b|ALTER\s+TABLE\b|model\s+\w+\s*\{|[<>][A-Za-z][\w:-]*(?:\s|>|\/))/iu.test(text))return undefined;
  if(/\b(?:postgres(?:ql)?|mysql):\/\/[^\s]+/i.test(text)||/\b(?:DATABASE_URL|OPENAI_API_KEY|STRIPE_SECRET_KEY)\s*=\s*[^\s]/.test(text))return undefined;
  return text.slice(0,max);
}

/** A provider hold is not a failed build or a confirmed charge. */
export function zoeProviderHoldMessage(files:number):string {
  return `Generation paused because the AI provider did not return a confirmed result. ${files>0?`${files} generated file(s) are preserved in Saved generation work. `:""}The saved revision is unchanged. The request may still have a credit reservation. Review its outcome before authorizing another request.`;
}
