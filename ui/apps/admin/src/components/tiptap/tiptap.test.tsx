import { describe, it, expect, vi, afterEach } from "vitest";
import type { ComponentProps } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Editor } from "@tiptap/react";
import type { EditorView } from "@tiptap/pm/view";
import { Tiptap } from "./tiptap";
import { LINK_EXAMPLES } from "./link-refusal-message";
import { shouldShowLinkBubble } from "./link-bubble-visibility";
import { MAX_UPLOAD_BYTES } from "@kari/shared/utils/upload-size";

// useEditor returns null until the editor instance exists. That never
// happens in these tests, so the toolbar's null guard is only reachable by
// forcing the hook to withhold the editor for one test.
// The same wrapper keeps the last editor instance to hand, which is the
// only way a test can reach the extensions the component configured.
const editorState = vi.hoisted(() => ({
  withheld: false,
  editor: null as Editor | null,
}));

vi.mock("@tiptap/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tiptap/react")>();
  return {
    ...actual,
    useEditor: ((...args: Parameters<typeof actual.useEditor>) => {
      const editor = actual.useEditor(...args);
      editorState.editor = editor;
      return editorState.withheld ? null : editor;
    }) as typeof actual.useEditor,
  };
});

// The link bubble's `options` prop, as the plugin wrapper received it on
// each render. Mocking the `/menus` subpath works for the same reason the
// `@tiptap/react` mock above does: link-bubble-menu.tsx imports it directly.
const bubbleOptions = vi.hoisted(() => ({ seen: [] as unknown[] }));

vi.mock("@tiptap/react/menus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tiptap/react/menus")>();
  const RecordingBubbleMenu = (
    props: ComponentProps<typeof actual.BubbleMenu>,
  ) => {
    bubbleOptions.seen.push(props.options);
    return <actual.BubbleMenu {...props} />;
  };
  return { ...actual, BubbleMenu: RecordingBubbleMenu };
});

const getEditor = () => {
  const editor = editorState.editor;
  if (!editor) {
    throw new Error("the editor was never created");
  }
  return editor;
};

afterEach(() => {
  editorState.withheld = false;
  editorState.editor = null;
  bubbleOptions.seen = [];
});

// Toolbar buttons carry a human-facing aria-label, so they can be looked
// up through their accessible name.
const getButton = (name: string) => screen.getByRole("button", { name });

// The link panel's input is the only named textbox; the editor itself is a
// contenteditable textbox with no accessible name.
const getLinkInput = () => screen.getByRole("textbox", { name: "link url" });
const queryLinkInput = () =>
  screen.queryByRole("textbox", { name: "link url" });

const renderTiptap = (content = "<p>hello</p>") => {
  const setContent = vi.fn();
  const onAddImage = vi.fn();
  const { container } = render(
    <Tiptap
      content={content}
      setContent={setContent}
      onAddImage={onAddImage}
    />,
  );
  return { container, setContent, onAddImage };
};

// The toolbar's buttons, in DOM order. Every one of them is an icon with a
// label, and the only other control in the row is the text-style select.
const toolbarButtons = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>(".control-group button"),
];

describe("Tiptap toolbar", () => {
  it("renders every control in its group", () => {
    const { container } = renderTiptap();

    // Four groups — marks, insert, lists, alignment — each a run of
    // buttons with its own wrapper, so the row wraps between groups
    // rather than mid-group at phone width.
    const groups = [
      ...container.querySelectorAll(".control-group > div > div"),
    ];
    expect(groups.map((group) => group.querySelectorAll("button").length)) //
      .toEqual([3, 2, 2, 4]);
    // Everything lives in a group now: no control is loose in the row.
    expect(toolbarButtons(container)).toHaveLength(11);
  });

  it("starts every wrapped toolbar row flush, with no stray divider", () => {
    // Visual review, PR #1088: at 390px the row wraps, and a group that
    // lands at the start of a line used to carry its hairline with it —
    // each wrapped row began with a divider and an indent, a ragged row
    // rather than a deliberate one. Every control now carries the SAME
    // lead (gap, hairline, gap); the row is pulled left by exactly that
    // lead and clipped just inside it, so whichever control starts a line
    // has its lead cut off and sits flush. Layout is not observable in
    // jsdom, so this pins the arrangement that produces it.
    const { container } = renderTiptap();
    const row = container.querySelector(".control-group > div")!;

    expect(row).toHaveClass(
      "-ml-[13px]",
      "[clip-path:inset(-1rem_-1rem_-1rem_15px)]",
    );
    for (const control of row.children) {
      expect(control).toHaveClass("ml-1.5", "border-l", "pl-1.5");
    }
  });

  it("omits the toolbar entirely until the editor exists", () => {
    editorState.withheld = true;
    const { container } = renderTiptap();

    expect(container.querySelector(".control-group")).toBeNull();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    // the editor slot still renders, so the toolbar can appear beside it
    expect(container.querySelector(".tiptap-container")).toBeInTheDocument();
  });

  it("leaves the text-style select blank on a block it cannot name", () => {
    // a code block is neither a heading nor a paragraph, so neither option
    // matches and the select falls back to no selection
    renderTiptap("<pre><code>const x = 1;</code></pre>");

    expect(screen.getByRole("combobox", { name: "text style" })).toHaveValue(
      "",
    );
  });

  it("draws the text-style select itself instead of wearing OS chrome", () => {
    // Visual review, PR #852: left with its native appearance this was the
    // one control in the toolbar the operating system drew — system arrow
    // and platform corners next to themed inputs and buttons. It stays a
    // real <select> (same role, same keyboard, no new dependency) with the
    // chrome switched off and our own chevron beside it.
    const { container } = renderTiptap();
    const select = screen.getByRole("combobox", { name: "text style" });

    expect(select).toHaveClass("appearance-none");

    // The chevron is decoration over a control that already names itself,
    // so it must neither be announced nor swallow the click that opens the
    // menu.
    const chevron = container.querySelector(".control-group svg.lucide");
    expect(chevron).toHaveAttribute("aria-hidden", "true");
    expect(chevron).toHaveClass("pointer-events-none");
  });

  it("labels every toolbar button and the block-style select", () => {
    const { container } = renderTiptap();

    for (const button of toolbarButtons(container)) {
      expect(button).toHaveAttribute("aria-label");
      expect(button.getAttribute("title")).toBe(
        button.getAttribute("aria-label"),
      );
    }
    expect(
      screen.getByRole("combobox", { name: "text style" }),
    ).toBeInTheDocument();
  });

  it("names the toolbar buttons in words rather than config slugs", () => {
    // The icons say nothing on their own: the accessible name is what a
    // screen reader announces and what the hover tooltip shows, so it has
    // to read as English rather than as the item's internal slug.
    const { container } = renderTiptap();

    const names = toolbarButtons(container).map((button) =>
      button.getAttribute("aria-label"),
    );

    // The board's order (`WorksEditor.png`): what the words look like,
    // then what they point at, then how the block is shaped.
    expect(names).toEqual([
      "Bold",
      "Italic",
      "Strikethrough",
      "Add or edit a link",
      "Add an image",
      "Bulleted list",
      "Numbered list",
      "Align left",
      "Align center",
      "Align right",
      "Justify",
    ]);
  });

  it("mounts without Tiptap's duplicate-extension warning", () => {
    const warn = vi.spyOn(console, "warn");
    renderTiptap();
    const messages = warn.mock.calls.map((call) => call.join(" "));
    expect(
      messages.filter((m) => m.includes("Duplicate extension names")),
    ).toEqual([]);
  });

  it.each(["Bold", "Italic", "Strikethrough"])(
    "marks the %s button active once toggled",
    async (mark) => {
      const user = userEvent.setup();
      renderTiptap();
      const button = getButton(mark);

      // aria-pressed is the WHOLE of the active state since #237: the
      // highlight a sighted author sees is drawn from this attribute
      // (`aria-pressed:bg-primary/10`), so the two can no longer drift
      // apart the way the old `is-active` class could.
      expect(button).toHaveAttribute("aria-pressed", "false");
      await user.click(button);
      expect(button).toHaveAttribute("aria-pressed", "true");
      await user.click(button);
      expect(button).toHaveAttribute("aria-pressed", "false");
    },
  );

  it("leaves aria-pressed off the buttons that are not toggles", async () => {
    const user = userEvent.setup();
    renderTiptap('<p><a href="https://x.test/">hello</a></p>');

    // The image picker acts once and stays put, and the link button is a
    // disclosure for the link panel — it reports aria-expanded, and
    // carrying aria-pressed as well would tell assistive tech two stories
    // about one press.
    for (const name of ["Add or edit a link", "Add an image"]) {
      expect(getButton(name)).not.toHaveAttribute("aria-pressed");
    }

    await user.click(getButton("Add or edit a link"));
    expect(getButton("Add or edit a link")).not.toHaveAttribute("aria-pressed");
  });

  it("tracks the active text alignment across the alignment buttons", async () => {
    const user = userEvent.setup();
    const { setContent } = renderTiptap();
    const center = getButton("Align center");
    const left = getButton("Align left");

    expect(center).toHaveAttribute("aria-pressed", "false");
    await user.click(center);
    expect(center).toHaveAttribute("aria-pressed", "true");
    expect(left).toHaveAttribute("aria-pressed", "false");
    // Tiptap 3's TextAlign extension terminates the inline style with a
    // semicolon; Tiptap 2 did not. Cosmetic in the stored HTML, and the
    // public site's renderer is indifferent to it.
    expect(setContent).toHaveBeenCalledWith(
      '<p style="text-align: center;">hello</p>',
    );

    await user.click(left);
    expect(left).toHaveAttribute("aria-pressed", "true");
    expect(center).toHaveAttribute("aria-pressed", "false");
  });

  it("toggles list types from the list buttons", async () => {
    const user = userEvent.setup();
    const { setContent } = renderTiptap();

    // The empty paragraph trailing each list is TrailingNode, which is on
    // so the cursor can get below a list that ends the post (#671).
    await user.click(getButton("Bulleted list"));
    expect(getButton("Bulleted list")).toHaveAttribute("aria-pressed", "true");
    expect(setContent).toHaveBeenLastCalledWith(
      "<ul><li><p>hello</p></li></ul><p></p>",
    );

    await user.click(getButton("Numbered list"));
    expect(getButton("Numbered list")).toHaveAttribute("aria-pressed", "true");
    expect(getButton("Bulleted list")).toHaveAttribute("aria-pressed", "false");
    expect(setContent).toHaveBeenLastCalledWith(
      "<ol><li><p>hello</p></li></ol><p></p>",
    );
  });

  it("shows the current block in the heading select and switches on change", async () => {
    const user = userEvent.setup();
    const { setContent } = renderTiptap();
    const select = screen.getByRole("combobox", { name: "text style" });

    expect(select).toHaveValue("p");
    await user.selectOptions(select, "h2");
    expect(select).toHaveValue("h2");
    // Again the trailing empty paragraph from TrailingNode (#671); it stays
    // in the document once the heading it followed becomes a paragraph.
    expect(setContent).toHaveBeenLastCalledWith("<h2>hello</h2><p></p>");

    await user.selectOptions(select, "p");
    expect(select).toHaveValue("p");
    expect(setContent).toHaveBeenLastCalledWith("<p>hello</p><p></p>");
  });

  it("does not open the link target when a link is clicked", () => {
    // A real click cannot reach the Link extension's handler under jsdom:
    // ProseMirror's own mousedown listener runs first and calls
    // posAtCoords, which needs document.elementFromPoint — jsdom has no
    // layout and no such method, so it throws before handleClick is ever
    // consulted. Invoking the prop the way EditorView does exercises the
    // configured extension's real click plugin instead of a stand-in.
    // jsdom's window.open only logs "Not implemented", so the spy both
    // records the call and silences it.
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const { container } = renderTiptap(
      '<p><a href="https://x.test/">hello</a></p>',
    );
    const view = getEditor().view;
    const anchor = container.querySelector(".editor a");
    expect(anchor).not.toBeNull();

    const event = new MouseEvent("click", { button: 0, bubbles: true });
    Object.defineProperty(event, "target", { value: anchor });
    const handled = view.someProp("handleClick", (handler) =>
      handler(view, 1, event),
    );

    expect(open).not.toHaveBeenCalled();
    // Unhandled, so ProseMirror goes on to place the cursor in the text.
    expect(handled).toBeFalsy();
  });

  it("keeps target=_blank on stored links so published posts open in a new tab", () => {
    const { container } = renderTiptap(
      '<p><a href="https://x.test/">hello</a></p>',
    );
    const anchor = container.querySelector(".editor a");

    expect(anchor).toHaveAttribute("target", "_blank");
  });

  it("opens the link panel from the link button and closes it again", async () => {
    const user = userEvent.setup();
    renderTiptap();

    expect(getButton("Add or edit a link")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await user.click(getButton("Add or edit a link"));
    expect(getLinkInput()).toBeInTheDocument();
    expect(getButton("Add or edit a link")).toHaveAttribute(
      "aria-expanded",
      "true",
    );

    await user.click(getButton("Add or edit a link"));
    expect(queryLinkInput()).toBeNull();
    expect(getButton("Add or edit a link")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("prefills the panel with the current link's href", async () => {
    const user = userEvent.setup();
    renderTiptap('<p><a href="https://x.test/">hello</a></p>');

    await user.click(getButton("Add or edit a link"));
    expect(getLinkInput()).toHaveValue("https://x.test/");
  });

  it("opens the panel empty when the cursor is not on a link", async () => {
    const user = userEvent.setup();
    renderTiptap();

    await user.click(getButton("Add or edit a link"));
    expect(getLinkInput()).toHaveValue("");
  });

  it("applies a typed url as a link", async () => {
    const user = userEvent.setup();
    const { setContent } = renderTiptap(
      '<p><a href="https://old.test/">hello</a></p>',
    );

    await user.click(getButton("Add or edit a link"));
    await user.clear(getLinkInput());
    await user.type(getLinkInput(), "https://example.com");
    await user.click(getButton("apply"));

    expect(setContent).toHaveBeenLastCalledWith(
      expect.stringContaining('href="https://example.com"'),
    );
    expect(queryLinkInput()).toBeNull();
  });

  it("submits the panel with Enter", async () => {
    const user = userEvent.setup();
    const { setContent } = renderTiptap(
      '<p><a href="https://old.test/">hello</a></p>',
    );

    await user.click(getButton("Add or edit a link"));
    await user.clear(getLinkInput());
    await user.type(getLinkInput(), "https://enter.test/{Enter}");

    expect(setContent).toHaveBeenLastCalledWith(
      expect.stringContaining('href="https://enter.test/"'),
    );
    expect(queryLinkInput()).toBeNull();
  });

  it("removes the link when the panel is submitted empty", async () => {
    const user = userEvent.setup();
    const { setContent } = renderTiptap(
      '<p><a href="https://x.test/">hello</a></p>',
    );

    await user.click(getButton("Add or edit a link"));
    await user.clear(getLinkInput());
    await user.click(getButton("apply"));

    expect(setContent).toHaveBeenLastCalledWith("<p>hello</p>");
    // The toolbar no longer carries an unlink button to read the result
    // off (#698), so ask the editor directly: the mark is gone, not just
    // absent from the serialised html.
    expect(getEditor().isActive("link")).toBe(false);
    expect(queryLinkInput()).toBeNull();
  });

  it("shows an inline error and keeps the panel open when the url is refused", async () => {
    const user = userEvent.setup();
    // Tiptap's Link extension rejects any protocol outside its allow-list,
    // reporting it by returning false rather than by throwing.
    const { setContent } = renderTiptap();

    await user.click(getButton("Add or edit a link"));
    await user.type(getLinkInput(), "javascript:alert(1)");
    await user.click(getButton("apply"));

    // The suggestions are derived from the editor the component actually
    // configured, so this asserts them against that live editor rather
    // than against a copy of the sentence.
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(/That link was not applied\. Try /);
    for (const { href } of LINK_EXAMPLES) {
      expect(alert).toHaveTextContent(href);
      expect(getEditor().can().setLink({ href })).toBe(true);
    }

    expect(getLinkInput()).toHaveValue("javascript:alert(1)");
    expect(setContent).not.toHaveBeenCalled();
    // The panel is still open, so the refusal can be corrected in place.
    expect(getButton("Add or edit a link")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("keeps the panel open when the block cannot hold a link", async () => {
    const user = userEvent.setup();
    // A code block allows no marks at all, so the extension refuses a URL
    // its allow-list is perfectly happy with. can().setLink only judges the
    // URL, so this refusal is invisible until the chain itself is asked.
    // Code blocks need no toolbar button to reach: StarterKit's ``` input
    // rule makes one.
    const { setContent } = renderTiptap("<pre><code>hello</code></pre>");

    await user.click(getButton("Add or edit a link"));
    await user.type(getLinkInput(), "https://example.com");
    await user.click(getButton("apply"));

    expect(screen.getByRole("alert")).toHaveTextContent(
      /this block cannot hold a link/,
    );
    expect(getLinkInput()).toHaveValue("https://example.com");
    expect(setContent).not.toHaveBeenCalled();
  });

  it("clears the error once the url is edited", async () => {
    const user = userEvent.setup();
    renderTiptap();

    await user.click(getButton("Add or edit a link"));
    await user.type(getLinkInput(), "javascript:alert(1)");
    await user.click(getButton("apply"));
    expect(screen.getByRole("alert")).toBeInTheDocument();

    await user.type(getLinkInput(), "!");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("closes the panel on Escape without touching the document", async () => {
    const user = userEvent.setup();
    const { setContent } = renderTiptap();

    await user.click(getButton("Add or edit a link"));
    await user.type(getLinkInput(), "https://example.com{Escape}");

    expect(queryLinkInput()).toBeNull();
    expect(setContent).not.toHaveBeenCalled();
  });

  it("closes the panel from the cancel button without applying", async () => {
    const user = userEvent.setup();
    const { setContent } = renderTiptap();

    await user.click(getButton("Add or edit a link"));
    await user.type(getLinkInput(), "https://example.com");
    await user.click(getButton("cancel"));

    expect(queryLinkInput()).toBeNull();
    expect(setContent).not.toHaveBeenCalled();
  });

  it("inserts the picked image with its uuid as the title", async () => {
    const user = userEvent.setup();
    // addImage creates a detached file input and clicks it; intercept the
    // click and recover the input from the spy's `this` contexts.
    const clickSpy = vi
      .spyOn(HTMLInputElement.prototype, "click")
      .mockImplementation(() => {});
    const { setContent, onAddImage } = renderTiptap();

    await user.click(getButton("Add an image"));
    const fileInput = clickSpy.mock.contexts[0] as HTMLInputElement;
    if (!fileInput) throw new Error("file input was not opened");
    expect(fileInput.getAttribute("accept")).toBe("image/*");

    const file = new File(["img-bytes"], "pic.png", { type: "image/png" });
    Object.defineProperty(fileInput, "files", { value: [file] });
    fileInput.onchange?.(new Event("change"));

    await waitFor(() => expect(onAddImage).toHaveBeenCalledTimes(1));
    const [sentFile, id] = onAddImage.mock.calls[0];
    expect(sentFile).toBe(file);
    // the inserted <img> carries the same uuid in its title attribute
    // (admin-other-works-page matches pending files against it)
    await waitFor(() =>
      expect(setContent).toHaveBeenCalledWith(
        expect.stringContaining(`title="${id}"`),
      ),
    );
    const html = setContent.mock.calls.at(-1)?.[0] as string;
    expect(html).toContain('src="data:image/png;base64');
  });

  it("refuses an image too big to upload and says what to do", async () => {
    // #711: the oversized file used to be handed to onAddImage and inlined
    // as a base64 preview, failing only at save as a generic notice.
    const user = userEvent.setup();
    const clickSpy = vi
      .spyOn(HTMLInputElement.prototype, "click")
      .mockImplementation(() => {});
    const { setContent, onAddImage } = renderTiptap("<p>kept</p>");

    await user.click(getButton("Add an image"));
    const fileInput = clickSpy.mock.contexts[0] as HTMLInputElement;
    const file = new File(["x"], "huge.jpg", { type: "image/jpeg" });
    Object.defineProperty(file, "size", { value: MAX_UPLOAD_BYTES + 1 });
    Object.defineProperty(fileInput, "files", { value: [file] });
    await act(async () => {
      fileInput.onchange?.(new Event("change"));
    });

    expect(screen.getByRole("alert")).toHaveTextContent(
      /too big to upload \(over 25 MB\)/,
    );
    expect(onAddImage).not.toHaveBeenCalled();
    expect(setContent).not.toHaveBeenCalled();
    expect(getEditor().getHTML()).toBe("<p>kept</p>");

    // Dismissable, so a stale message does not hang over the toolbar.
    await user.click(getButton("OK"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("clears the too-big message when a usable image is picked", async () => {
    const user = userEvent.setup();
    const clickSpy = vi
      .spyOn(HTMLInputElement.prototype, "click")
      .mockImplementation(() => {});
    const { onAddImage } = renderTiptap();

    const pick = async (file: File) => {
      clickSpy.mockClear();
      await user.click(getButton("Add an image"));
      const fileInput = clickSpy.mock.contexts[0] as HTMLInputElement;
      Object.defineProperty(fileInput, "files", { value: [file] });
      await act(async () => {
        fileInput.onchange?.(new Event("change"));
      });
    };

    const huge = new File(["x"], "huge.jpg", { type: "image/jpeg" });
    Object.defineProperty(huge, "size", { value: MAX_UPLOAD_BYTES + 1 });
    await pick(huge);
    expect(screen.getByRole("alert")).toBeInTheDocument();

    await pick(new File(["img"], "small.png", { type: "image/png" }));
    expect(onAddImage).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps an empty paragraph after a document ending in a list", async () => {
    // TrailingNode (bundled with Tiptap 3's StarterKit) adds an empty
    // paragraph after a closing list or image so the cursor can get past it
    // and the writing carries on. It is enabled on purpose (#671); this pins
    // it, because turning it off again would silently trap the cursor.
    const user = userEvent.setup();
    const { setContent } = renderTiptap("<ul><li><p>only item</p></li></ul>");

    await user.click(getButton("Numbered list"));

    expect(setContent).toHaveBeenLastCalledWith(
      "<ol><li><p>only item</p></li></ol><p></p>",
    );
  });

  it("keeps an empty paragraph after a document ending in an image", async () => {
    // The reason the extension is on: an image is the last thing a post
    // often ends with, and without a paragraph after it there is nowhere to
    // put the cursor to keep writing.
    const { setContent } = renderTiptap(
      '<img src="https://x.test/a.png" alt="a">',
    );

    // The editor settles the paragraph in as it opens (#962), so it is
    // there before she clicks — and opening the post is not an edit.
    // Matched on the tail: the image's own attributes are not pinned here.
    await waitFor(() => expect(getEditor().getHTML()).toMatch(/<p><\/p>$/));
    await act(async () => {
      getEditor().commands.focus();
    });

    expect(setContent).not.toHaveBeenCalled();
  });

  // #962: TrailingNode appends its paragraph on the editor's first
  // transaction. If that were her first click, merely opening an old post
  // that ends in a list, heading or image would report changed content and
  // the page would ask her to save a post she never touched.
  describe("opening a post is not an edit", () => {
    const LIST = "<ul><li><p>only item</p></li></ul>";

    it.each([
      ["a list", LIST, `${LIST}<p></p>`],
      ["a heading", "<h2>hello</h2>", "<h2>hello</h2><p></p>"],
      ["a paragraph", "<p>hello</p>", "<p>hello</p>"],
    ])(
      "reports no change for a post ending in %s, even once clicked into",
      async (_, content, settled) => {
        const { setContent } = renderTiptap(content);

        await waitFor(() => expect(getEditor().getHTML()).toBe(settled));
        await act(async () => {
          getEditor().commands.setTextSelection(1);
        });
        await act(async () => {
          getEditor().commands.focus();
        });

        expect(setContent).not.toHaveBeenCalled();
      },
    );

    it("still reports her first real edit, paragraph and all", async () => {
      const { setContent } = renderTiptap(LIST);
      await waitFor(() => expect(getEditor().getHTML()).toBe(`${LIST}<p></p>`));

      await act(async () => {
        getEditor().chain().focus("end").insertContent("typed").run();
      });

      expect(setContent).toHaveBeenCalledTimes(1);
      expect(setContent).toHaveBeenCalledWith(`${LIST}<p>typed</p>`);
    });

    it("leaves nothing to undo on an untouched post", async () => {
      renderTiptap(LIST);
      await waitFor(() => expect(getEditor().getHTML()).toBe(`${LIST}<p></p>`));

      expect(getEditor().can().undo()).toBe(false);
    });
  });

  it("ignores ctrl+u: underline is not part of the schema", async () => {
    // StarterKit bundles Underline too, but it stays off (#671): underlined
    // text that is not a link reads as a mistake on the web, and the toolbar
    // offers no way to take the mark off again. Ctrl+U is its shortcut, so
    // pressing it here must leave the text exactly as it was.
    const { setContent } = renderTiptap("<p>hello</p>");
    const editor = getEditor();

    await act(async () => {
      editor.commands.setTextSelection({ from: 1, to: 6 });
    });
    await act(async () => {
      fireEvent.keyDown(editor.view.dom, { key: "u", ctrlKey: true });
      fireEvent.keyDown(editor.view.dom, { key: "u", metaKey: true });
    });

    expect(editor.getHTML()).toBe("<p>hello</p>");
    expect(setContent).not.toHaveBeenCalledWith(expect.stringContaining("<u>"));
  });

  it("closes the picker without side effects when no file is chosen", async () => {
    const user = userEvent.setup();
    const clickSpy = vi
      .spyOn(HTMLInputElement.prototype, "click")
      .mockImplementation(() => {});
    const { onAddImage } = renderTiptap();

    await user.click(getButton("Add an image"));
    const fileInput = clickSpy.mock.contexts[0] as HTMLInputElement;
    Object.defineProperty(fileInput, "files", { value: [] });
    fileInput.onchange?.(new Event("change"));
    expect(onAddImage).not.toHaveBeenCalled();
  });
});

// The bubble menu that appears over a link the cursor is sitting in.
describe("Tiptap link bubble menu", () => {
  const LINKED = '<p><a href="https://x.test/">hello</a></p>';

  // shouldShow receives the live view; only its focus report matters here,
  // and jsdom cannot supply a real one (see focusEditor below), so the
  // predicate is asked directly with the focus state each case is about.
  const askPredicate = (focused: boolean, element?: HTMLElement) =>
    shouldShowLinkBubble({
      editor: getEditor(),
      element: element ?? document.createElement("div"),
      view: { hasFocus: () => focused } as unknown as EditorView,
    });

  // jsdom implements no layout and does not treat a contenteditable element
  // as focusable, so editor.commands.focus() leaves document.activeElement
  // on the body and view.hasFocus() false — the bubble would never appear.
  // Stubbing the view's focus report and then moving the cursor for real
  // drives the plugin through its own show path: a collapsed selection
  // skips the 250 ms update debounce, so the menu is up synchronously.
  const focusEditor = async (pos = 2) => {
    const editor = getEditor();
    vi.spyOn(editor.view, "hasFocus").mockReturnValue(true);
    await act(async () => {
      editor.commands.setTextSelection(pos);
    });
  };

  const queryBubble = () =>
    screen.queryByRole("group", { name: "link actions" });

  it("shows the bubble for a cursor inside a link in a focused editor", () => {
    renderTiptap(LINKED);
    expect(askPredicate(true)).toBe(true);
  });

  it("keeps the bubble away from text that is not a link", () => {
    renderTiptap();
    expect(askPredicate(true)).toBe(false);
  });

  it("hides the bubble once focus leaves both the editor and the bubble", () => {
    renderTiptap(LINKED);
    expect(askPredicate(false)).toBe(false);
  });

  it("keeps the bubble up while focus is inside the bubble itself", () => {
    // Clicking "edit" or "remove" moves focus off the editor and into the
    // menu; the menu has to survive its own buttons being pressed.
    renderTiptap(LINKED);
    const element = document.createElement("div");
    const button = document.createElement("button");
    element.appendChild(button);
    document.body.appendChild(element);
    button.focus();

    expect(document.activeElement).toBe(button);
    expect(askPredicate(false, element)).toBe(true);
  });

  it("offers no bubble while the editor is read-only", () => {
    renderTiptap(LINKED);
    act(() => {
      getEditor().setEditable(false);
    });

    expect(askPredicate(true)).toBe(false);
  });

  it("mounts the bubble inside the editor's positioned wrapper", async () => {
    // The plugin places the bubble with floating-ui's `absolute` strategy,
    // whose coordinates are relative to the bubble's offsetParent. Only a
    // positioned wrapper INSIDE `.admin-content` makes the bubble move with
    // its link when the page scrolls (#700). jsdom lays nothing out, so the
    // parent and the class are the mechanism under test here; the geometry
    // itself is asserted by the "link bubble follows its link" journey in
    // e2e/admin-journeys.spec.ts.
    const { container } = renderTiptap(LINKED);
    await focusEditor();

    const bubble = queryBubble()!;
    const wrapper = container.querySelector(".editor")!;
    expect(bubble.parentElement).toBe(wrapper);
    expect(wrapper).toHaveClass("relative");
    expect(bubble.style.position).toBe("absolute");
  });

  it("places the bubble below its link and hands the plugin one options object", async () => {
    // Above its link, a first-line link's bubble sat on the toolbar's first
    // controls (#989); below, it cannot reach the toolbar on any line. The
    // geometry is asserted by the "link bubble follows its link" journey in
    // e2e/admin-journeys.spec.ts; jsdom lays nothing out.
    renderTiptap(LINKED);
    await focusEditor();
    expect(bubbleOptions.seen.at(-1)).toMatchObject({ placement: "bottom" });

    // Every transaction re-renders the toolbar, and the plugin wrapper
    // dispatches an options update whenever the object's identity
    // changes — so a fresh object per render would feed back on itself.
    const renders = bubbleOptions.seen.length;
    await act(async () => {
      getEditor().commands.setTextSelection(3);
    });
    expect(bubbleOptions.seen.length).toBeGreaterThan(renders);
    expect(bubbleOptions.seen.at(-1)).toBe(bubbleOptions.seen.at(-2));
  });

  it("keeps the bubble inside the writing surface, clear of its edges", async () => {
    // Centred under a link at the start of a line, the bubble used to hang
    // off the card's left edge, or sit flush on the screen edge at 390px
    // (#1279). Shift is bounded by the element the plugin appends the
    // bubble to — the `.editor` wrapper — with a margin to spare.
    renderTiptap(LINKED);
    await focusEditor();
    const { shift } = bubbleOptions.seen.at(-1) as {
      shift: (state: unknown) => { boundary: unknown; padding: number };
    };
    expect(typeof shift).toBe("function");

    const wrapper = document.createElement("div");
    const floating = document.createElement("div");
    wrapper.append(floating);
    const derived = shift({ elements: { floating } });
    expect(derived.boundary).toBe(wrapper);
    expect(derived.padding).toBeGreaterThan(0);

    // Not yet appended anywhere: fall back to the plugin's own boundary.
    const loose = document.createElement("div");
    expect(shift({ elements: { floating: loose } }).boundary).toBe(
      "clippingAncestors",
    );
  });

  it("shows the link's address with edit and remove actions", async () => {
    renderTiptap(LINKED);
    await focusEditor();

    expect(queryBubble()).toBeInTheDocument();
    const address = screen.getByRole("link", { name: "https://x.test/" });
    expect(address).toHaveAttribute("href", "https://x.test/");
    // The address is a peek at where the link goes, so it must not navigate
    // the admin away from the post being written.
    expect(address).toHaveAttribute("target", "_blank");
    expect(address).toHaveAttribute("rel", "noopener noreferrer");
    expect(getButton("edit")).toBeInTheDocument();
    expect(getButton("remove")).toBeInTheDocument();
  });

  it("shows no bubble in a document with no link under the cursor", async () => {
    renderTiptap();
    await focusEditor();

    expect(queryBubble()).toBeNull();
    expect(screen.queryByRole("button", { name: "edit" })).toBeNull();
  });

  it("opens the toolbar's link panel prefilled from the edit action", async () => {
    const user = userEvent.setup();
    const { setContent } = renderTiptap(LINKED);
    await focusEditor();

    await user.click(getButton("edit"));

    // The panel is the one place a url is typed, so edit reuses it rather
    // than offering a second input inside the bubble.
    expect(getLinkInput()).toHaveValue("https://x.test/");
    expect(getButton("Add or edit a link")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    // ...and the bubble stands down while the panel is open, so only one
    // link surface is ever on screen at a time.
    await waitFor(() => expect(queryBubble()).toBeNull());
    expect(setContent).not.toHaveBeenCalled();
  });

  it("leaves no empty bubble behind when edit is pressed mid-selection", async () => {
    // #1123: selecting text arms the plugin's 250 ms update debounce, and
    // opening the link panel unmounts the bubble. bubble-menu 3.31.4 left
    // that timer running past destroy(), so it fired afterwards and put
    // the dead menu's element back in the editor: an empty, visible,
    // focusable (tabIndex 0) "link actions" group that nothing ever
    // removed, one more per occurrence. Fake timers make the window exact.
    vi.useFakeTimers();
    try {
      const { container } = renderTiptap(
        '<p><a href="https://x.test/">hello</a> world</p>',
      );
      await focusEditor();
      // Counted by selector, not by role: an orphan is empty, so it is
      // the element itself, not its contents, that has to be found.
      const groups = () =>
        container.querySelectorAll(
          '.editor [role="group"][aria-label="link actions"]',
        );
      expect(groups()).toHaveLength(1);

      // A non-empty selection inside the link, then "edit" at once, while
      // the debounce is still pending.
      act(() => {
        getEditor().commands.setTextSelection({ from: 1, to: 4 });
      });
      fireEvent.click(getButton("edit"));
      expect(getLinkInput()).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(groups()).toHaveLength(0);

      // Closing the panel brings back one bubble, and only one.
      fireEvent.keyDown(getLinkInput(), { key: "Escape" });
      await focusEditor();
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(queryLinkInput()).toBeNull();
      expect(groups()).toHaveLength(1);
      expect(groups()[0].children.length).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("strips the link from the remove action", async () => {
    const user = userEvent.setup();
    const { setContent } = renderTiptap(LINKED);
    await focusEditor();

    await user.click(getButton("remove"));

    expect(setContent).toHaveBeenLastCalledWith("<p>hello</p>");
    expect(getEditor().isActive("link")).toBe(false);
    await waitFor(() => expect(queryBubble()).toBeNull());
  });
});
