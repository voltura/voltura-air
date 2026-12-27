// Some IMEs clear isComposing before the final keydown.
export function isCompositionKey(event: { isComposing: boolean; keyCode?: number }) {
  return event.isComposing || event.keyCode === 229;
}
