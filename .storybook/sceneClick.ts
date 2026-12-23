/**
 * A scene's `click` step. `HTMLElement.click()` on a `:disabled` control silently does nothing, so
 * a script whose earlier step failed would draw the wrong state under the right name. The step
 * waits for the control to be enabled and throws at the deadline. Only `:disabled`: an
 * `aria-disabled` control still takes a click, which a scene may want.
 */
export async function clickWhenEnabled(
  element: HTMLElement,
  selector: string,
  timeoutMs = 10_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (element.matches(':disabled')) {
    if (Date.now() > deadline) throw new Error(`Scene: ${selector} is disabled`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  element.click();
}
