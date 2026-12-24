import type { ComponentProps } from "react";
import { Editor } from "@tiptap/react";
// Tiptap 3 moved the React menu components out of the package root: they
// pull in floating-ui and the bubble/floating menu extensions, which nobody
// importing an editor should pay for. Hence the `/menus` subpath, and hence
// this app declaring those two extensions itself rather than leaning on
// @tiptap/react listing them as optional dependencies.
import { BubbleMenu } from "@tiptap/react/menus";

import { Button } from "../ui/button";
import { shouldShowLinkBubble } from "./link-bubble-visibility";

/** Room the bubble keeps from the writing surface's side edges, in px. */
const BUBBLE_EDGE_GAP = 8;

/**
 * Below its link, like a link chip in a docs app. The toolbar sits directly
 * above the post, so a bubble placed above a first-line link used to cover
 * its first controls (#989); hanging below, it cannot reach the toolbar on
 * any line. Offset and flip stay the plugin's defaults, so the bubble only
 * goes above when there is no room below it — which, for a first-line link
 * clicked at the very bottom of the screen, still puts it on the toolbar
 * rather than cutting it off.
 *
 * Shift is the one default replaced. Centred under a short link at the
 * start of a line, the bubble reaches well left of the words; the
 * default shift only stops it at the scroller's edge, with no gap, so it
 * hung off the editor card at 1280px and sat flush on the screen edge at
 * 390px (#1279). Bounded by the element the plugin appends it to — the
 * `.editor` wrapper, the writing surface's full width — it stays inside
 * the card with a margin. Only sideways: shift leaves the cross axis
 * alone, so the bubble still hangs below its link.
 *
 * Module-level on purpose: the plugin wrapper dispatches an options update
 * whenever this object's identity changes, and every transaction
 * re-renders the toolbar, so an inline literal would feed back on itself.
 * Hence the boundary is derived when floating-ui runs, not captured here.
 */
const BUBBLE_OPTIONS: NonNullable<
  ComponentProps<typeof BubbleMenu>["options"]
> = {
  placement: "bottom",
  shift: ({ elements }) => ({
    boundary: elements.floating.parentElement ?? "clippingAncestors",
    padding: BUBBLE_EDGE_GAP,
  }),
};

/**
 * The address of the link under the cursor, with the actions for it: open
 * it in a new tab, edit it in the toolbar's link panel, or take it off.
 *
 * Its skin is the toolbar link panel's, so the editor offers one look for
 * link editing wherever it happens.
 *
 * Position, width, visibility and opacity are set INLINE by the bubble-menu
 * plugin, so nothing here may declare them: floating-ui owns where this
 * sits (below its link, see BUBBLE_OPTIONS), and these classes own what
 * it looks like once it gets there.
 * The plugin's `absolute` coordinates are relative to the `.editor` wrapper
 * in `tiptap.tsx`, which is `relative` for exactly that reason: it keeps
 * the bubble on its link while the page scrolls (#700).
 */
export const LinkBubbleMenu = ({
  editor,
  onEdit,
}: {
  editor: Editor;
  onEdit: () => void;
}) => {
  // Undefined off a link. The menu is hidden then, but its children are
  // still rendered into the plugin's (detached) element.
  const href: string = editor.getAttributes("link").href ?? "";

  return (
    <BubbleMenu
      editor={editor}
      shouldShow={shouldShowLinkBubble}
      options={BUBBLE_OPTIONS}
      // Narrow enough to sit beside the words it belongs to at 390px,
      // where shift nudges it back inside the writing surface.
      className="border-border bg-card flex max-w-[280px] items-center gap-2 rounded-lg border p-1.5 shadow-[0_4px_16px_rgba(74,62,40,0.16)]"
      role="group"
      aria-label="link actions"
    >
      <a
        // A long url would push the actions off the bubble, so it gets an
        // ellipsis and keeps the whole address in its title. Maroon,
        // because it points out of the app — the one thing that colour
        // means on this palette.
        className="text-accent max-w-[150px] overflow-hidden font-sans text-xs text-ellipsis whitespace-nowrap"
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        // The address is truncated to keep the bubble small, so the whole
        // of it stays available on hover.
        title={href}
      >
        {href}
      </a>
      <Button type="button" variant="secondary" size="sm" onClick={onEdit}>
        edit
      </Button>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        // unsetLink extends an empty mark range, so a resting cursor is
        // enough — the words do not have to be selected first.
        onClick={() => editor.chain().focus().unsetLink().run()}
      >
        remove
      </Button>
    </BubbleMenu>
  );
};
