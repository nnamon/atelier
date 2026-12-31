import { useState } from "react";

const BAR_PX = 40;

/**
 * The studio's bar over a web page. It floats, and slides away while somebody reads, only over pages that said it can't
 * cover anything of theirs for good. The page then leaves room for it at its top. Everything stays where it is on screen
 * when that changes, because the page makes the room in the moment its frame gets larger.
 */
export function usePageBar(mayFloat: boolean) {
  const [floatsBar, onShape] = useState(false);
  const [insetPx, onInset] = useState(0);
  return {
    isFloating: insetPx > 0,
    /** For the `SandboxView`. */
    page: { topInsetPx: mayFloat && floatsBar ? BAR_PX : 0, onShape, onInset },
  };
}
