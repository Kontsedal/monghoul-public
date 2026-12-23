/**
 * What is on screen right now, by `data-testid`.
 *
 * Authoring anything against this app is mostly finding out what it calls the thing you want to
 * click, and the alternative to this is reading `.tsx` files for an attribute that may be on a
 * wrapper rather than the control. This prints what is actually rendered and visible.
 *
 * Shared by `record-video.ts` and `scene-shot.ts`, so its one subtlety lives in one place: the
 * expression crosses as a STRING, because `tsconfig.scripts.json` extends the node project and its
 * `lib` is `esnext` with no DOM in it. A callback would not compile.
 */
import type { Page } from 'playwright';

export async function visibleTestIds(page: Page): Promise<string[]> {
  const ids = await page.evaluate<string[]>(
    `[...document.querySelectorAll('[data-testid]')]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        return box.width > 0 && box.height > 0;
      })
      .map((element) => element.getAttribute('data-testid') ?? '')
      .filter(Boolean)
      .sort()`
  );
  return [...new Set(ids)];
}

export async function printVisibleTestIds(page: Page): Promise<void> {
  const ids = await visibleTestIds(page);
  console.log(`\n  ${ids.length} visible testids:`);
  for (const id of ids) console.log(`    ${id}`);
}
