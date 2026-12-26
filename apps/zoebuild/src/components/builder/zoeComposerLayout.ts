/** Measure the compact width independently of the current visual layout.
 * A long line must not alternate between compact and expanded when the wider
 * expanded field fits it on one line. The editable textarea is never remounted.
 */
export function syncZoeComposerLayout(input: {
  row: HTMLElement;
  textarea: HTMLTextAreaElement;
  measure: HTMLTextAreaElement;
  leading: HTMLElement;
  trailing: HTMLElement;
  hasAttachments: boolean;
}) {
  const { row, textarea, measure, leading, trailing, hasAttachments } = input;
  const css = getComputedStyle(row);
  const pixels = (value: string) => Number.parseFloat(value) || 0;
  // Read the same resolved constraints that CSS applies to the visible input.
  // A density change must never require a second JS sizing policy.
  const textCss = getComputedStyle(textarea);
  const minimum = pixels(textCss.minHeight);
  const maximum = Math.max(minimum, pixels(textCss.maxHeight));
  const fullWidth = Math.max(0, row.clientWidth - pixels(css.paddingLeft) - pixels(css.paddingRight));
  const compactWidth = Math.max(0, fullWidth - leading.getBoundingClientRect().width - trailing.getBoundingClientRect().width - 2 * pixels(css.columnGap));
  const text = textarea.value;
  // A placeholder is not draft content; an empty prompt stays one quiet line.
  measure.value = text;
  measure.style.height = `${minimum}px`;
  const heightAt = (width: number) => {
    measure.style.width = `${Math.max(1, width)}px`;
    return text.length ? Math.max(minimum, measure.scrollHeight) : minimum;
  };
  const compactHeight = heightAt(compactWidth);
  const expanded = hasAttachments || compactWidth < 64 || /[\r\n]/.test(text) || compactHeight > minimum + 1;
  const height = Math.min(maximum, expanded ? heightAt(fullWidth) : compactHeight);
  row.dataset.expanded = String(expanded);
  row.dataset.hasAttachments = String(hasAttachments);
  textarea.style.height = `${height}px`;
  return { expanded, height };
}
