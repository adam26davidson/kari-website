import "./tiptap.css";

import TextAlign from "@tiptap/extension-text-align";
import Image from "@tiptap/extension-image";
import { Editor, EditorContent, useEditor } from "@tiptap/react";
import { FormEvent, useState } from "react";
import StarterKit from "@tiptap/starter-kit";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  ChevronDown,
  Italic,
  Link,
  List,
  ListOrdered,
  // Aliased because `Image` in this file is already tiptap's image
  // extension, imported above.
  Image as ImageIcon,
  Strikethrough,
  type LucideIcon,
} from "lucide-react";
import { v4 as uuidv4 } from "uuid";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { cn } from "../ui/cn";
import { PINNED_CONTROLS_CLEARANCE } from "../editor-page/pinned-controls";
import { LinkBubbleMenu } from "./link-bubble-menu";
import { linkRefusedMessage } from "./link-refusal-message";
import { uploadSizeProblem } from "@kari/shared/utils/upload-size";

const HEADING_LEVELS = [1, 2, 3] as const;

// The Link extension reports a refusal by returning false from setLink
// rather than by throwing, so the panel says so instead of failing
// silently. A URL can be refused for what it is (a protocol outside the
// allow-list: javascript:, data:, ...) -- linkRefusedMessage asks the live
// editor what to suggest instead -- or for where it lands (a block that
// holds no marks at all), which is this message.
const LINK_UNSUPPORTED_HERE_MESSAGE =
  "That link was not applied: this block cannot hold a link.";

// Whether a link mark is legal where the selection starts. can() cannot
// answer this for a collapsed cursor — ProseMirror's canSetMark only tests
// mark exclusion there, never the parent node's allowed marks — so a
// cursor inside a code block passes every check the extension offers,
// stores a link mark the block then silently drops, and reports success.
// Reachable without a toolbar button: StarterKit's ``` input rule makes a
// code block.
const blockAcceptsLinks = (editor: Editor) =>
  editor.state.selection.$from.parent.type.allowsMarkType(
    editor.schema.marks.link,
  );

// Toolbar items that drive menu state rather than the document receive
// these callbacks alongside the editor.
interface MenuActions {
  toggleLinkPanel: () => void;
  addImage: () => void;
}

interface ToolbarItem {
  // The internal slug: a stable React key and the handle the toolbar uses
  // to single an item out. Never shown to anyone.
  name: string;
  // What the button is called out loud. Every button here is an icon with
  // no text beside it, so this is the whole of what a screen reader
  // announces and what the hover tooltip says.
  label: string;
  icon: LucideIcon;
  command: (editor: Editor, menu: MenuActions) => void;
  isActive?: (editor: Editor) => boolean;
}

interface ToolbarGroup {
  name: string;
  items: ToolbarItem[];
}

// The board's order (`WorksEditor.png`): what the words look like, then
// what they point at, then how the block is shaped. Every group is a group
// now — the old `grouped` flag existed because three of them sat inside a
// shared grey slab and the other two did not, which grouped by look rather
// than by meaning and left the insert buttons floating loose. Each group
// is a run of ghost buttons behind a hairline, so the toolbar reads as
// five short sentences instead of eleven identical glyphs (visual
// review, PR #829; the 390px wrap remainder is #975).
// The gap, hairline and gap every toolbar control leads with. MenuBar's
// row pulls itself left by this (13px) so a lead at the start of a line
// is clipped away; change one and the row's offset must follow.
const CONTROL_LEAD = "ml-1.5 border-l pl-1.5";

const TOOLBAR_GROUPS: ToolbarGroup[] = [
  {
    name: "marks",
    items: [
      {
        name: "bold",
        label: "Bold",
        icon: Bold,
        command: (editor) => editor.chain().focus().toggleBold().run(),
        isActive: (editor) => editor.isActive("bold"),
      },
      {
        name: "italic",
        label: "Italic",
        icon: Italic,
        command: (editor) => editor.chain().focus().toggleItalic().run(),
        isActive: (editor) => editor.isActive("italic"),
      },
      {
        name: "strike",
        label: "Strikethrough",
        icon: Strikethrough,
        command: (editor) => editor.chain().focus().toggleStrike().run(),
        isActive: (editor) => editor.isActive("strike"),
      },
    ],
  },
  // What the words point at: putting a link or a picture into the post.
  // There is no unlink button here any more (#698). Taking a link off is
  // the bubble menu's "remove", which appears on the link itself exactly
  // when the toolbar button would have been enabled, and the link panel's
  // "submit it empty" — so the toolbar's third way said the same thing a
  // third time, and spent an icon and a permanently-greyed slot on a row
  // that already wraps at 390px. The boards draw this group as link +
  // image (`WorksEditor.png`, `WorksEditorMobile.png`).
  {
    name: "insert",
    items: [
      {
        name: "link",
        label: "Add or edit a link",
        icon: Link,
        command: (_editor, menu) => menu.toggleLinkPanel(),
        isActive: (editor) => editor.isActive("link"),
      },
      {
        name: "image",
        label: "Add an image",
        icon: ImageIcon,
        command: (_editor, menu) => menu.addImage(),
      },
    ],
  },
  {
    name: "lists",
    items: [
      {
        name: "bullet-list",
        label: "Bulleted list",
        icon: List,
        command: (editor) => editor.chain().focus().toggleBulletList().run(),
        isActive: (editor) => editor.isActive("bulletList"),
      },
      {
        name: "ordered-list",
        label: "Numbered list",
        icon: ListOrdered,
        command: (editor) => editor.chain().focus().toggleOrderedList().run(),
        isActive: (editor) => editor.isActive("orderedList"),
      },
    ],
  },
  {
    name: "alignment",
    items: (
      [
        { align: "left", label: "Align left", icon: AlignLeft },
        { align: "center", label: "Align center", icon: AlignCenter },
        { align: "right", label: "Align right", icon: AlignRight },
        { align: "justify", label: "Justify", icon: AlignJustify },
      ] as const
    ).map(({ align, label, icon }) => ({
      name: `align-${align}`,
      label,
      icon,
      command: (editor) => editor.chain().focus().setTextAlign(align).run(),
      isActive: (editor) => editor.isActive({ textAlign: align }),
    })),
  },
];

const ToolbarButton = ({
  editor,
  item,
  menu,
  expanded,
}: {
  editor: Editor;
  item: ToolbarItem;
  menu: MenuActions;
  expanded?: boolean;
}) => {
  const active = item.isActive?.(editor);
  // Capitalised so JSX renders the component this item carries rather than
  // treating `item.icon` as an HTML tag name.
  const Icon = item.icon;

  return (
    <button
      type="button"
      onClick={() => item.command(editor, menu)}
      aria-expanded={expanded}
      // The highlight says "this is on" to anyone who can see it;
      // aria-pressed says the same thing to anyone who cannot. A button
      // that discloses a panel reports aria-expanded instead — carrying
      // both would tell assistive tech two stories about one press — and a
      // button that just acts once reports neither.
      aria-pressed={expanded === undefined ? active : undefined}
      // Ghost until it is on or under the pointer, and then the board's
      // filled green pill (`WorksEditor.png`). Driven off `aria-pressed`
      // and `aria-expanded` rather than off a class of its own: the state
      // a screen reader is told and the state a sighted author sees are
      // then the SAME fact, and cannot drift apart the way an `is-active`
      // class could.
      className={cn(
        "text-muted-foreground inline-flex size-9 shrink-0 cursor-pointer",
        "items-center justify-center rounded-md bg-transparent",
        "transition-colors hover:bg-muted hover:text-foreground",
        "aria-pressed:bg-primary/10 aria-pressed:text-primary",
        "aria-expanded:bg-primary/10 aria-expanded:text-primary",
        "[&_svg]:size-4",
      )}
      aria-label={item.label}
      title={item.label}
    >
      <Icon />
    </button>
  );
};

const MenuBar = ({
  editor,
  onAddImage,
}: {
  editor: Editor | null;
  onAddImage: (file: File, id: string) => void;
}) => {
  // null = the link panel is closed; a string = the current input value.
  // Declared above the null guard so the hook order never changes.
  const [linkDraft, setLinkDraft] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  // Why the last picked image was turned away (#711).
  const [imageProblem, setImageProblem] = useState<string | null>(null);

  if (!editor) {
    return null;
  }

  // Opening the panel prefills it with whatever link the cursor is in, so
  // the bubble menu's "edit" and the toolbar's link button land in the same
  // place with the same value.
  const openLinkPanel = () => {
    setLinkError(null);
    setLinkDraft(editor.getAttributes("link").href ?? "");
  };

  const toggleLinkPanel = () => {
    if (linkDraft !== null) {
      setLinkError(null);
      setLinkDraft(null);
      return;
    }
    openLinkPanel();
  };

  // The draft is passed in rather than read from state so the caller's
  // "panel is open" narrowing carries the non-null type through.
  const applyLink = (event: FormEvent, draft: string) => {
    event.preventDefault();
    const href = draft.trim();

    if (href === "") {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      setLinkDraft(null);
      return;
    }

    // Where first: a block that takes no marks refuses any URL, however
    // impeccable, and only this check sees it coming.
    if (!blockAcceptsLinks(editor)) {
      setLinkError(LINK_UNSUPPORTED_HERE_MESSAGE);
      return;
    }

    // Then what. Asking can() before applying, rather than only reading
    // the chain's return value, keeps a refusal from moving the caret:
    // chain().focus() hands focus to the editor on the next frame even
    // when setLink then refuses the href, pulling it out of the panel the
    // author still needs to correct. The applied chain's own result is
    // still the last word, so a refusal neither check predicted surfaces
    // as an error rather than as a discarded URL.
    const applied =
      editor.can().setLink({ href }) &&
      editor.chain().focus().extendMarkRange("link").setLink({ href }).run();

    if (!applied) {
      setLinkError(linkRefusedMessage(editor));
      return;
    }

    setLinkDraft(null);
  };

  const addImage = () => {
    // prompt user to select a file
    const input = document.createElement("input");
    input.setAttribute("type", "file");
    input.setAttribute("accept", "image/*");
    input.click();
    input.onchange = async () => {
      const file = input.files?.[0];

      if (!file) {
        return;
      }

      // Turned away before anything is inserted or queued for upload: the
      // API would refuse it anyway, but only at save, after a long upload
      // and as a generic failure (#711).
      const sizeProblem = uploadSizeProblem(file);
      setImageProblem(sizeProblem);
      if (sizeProblem) {
        return;
      }

      const id = uuidv4();

      onAddImage(file, id);

      const reader = new FileReader();
      reader.onload = () => {
        const base64String = reader.result as string;
        editor.chain().focus().setImage({ src: base64String, title: id }).run();
      };
      reader.readAsDataURL(file);
    };
  };

  const activeHeadingLevel = HEADING_LEVELS.find((level) =>
    editor.isActive("heading", { level }),
  );
  const headingValue = activeHeadingLevel
    ? `h${activeHeadingLevel}`
    : editor.isActive("paragraph")
      ? "p"
      : "";

  const menu: MenuActions = { toggleLinkPanel, addImage };

  return (
    // `control-group` is NOT styling — it is how the admin e2e journeys
    // scope to the toolbar (e2e/admin-journeys.spec.ts), the same
    // convention `data-editor` and `tiptap-container` document. The
    // stylesheet that used to key off it is gone.
    <div className="control-group border-border bg-muted/40 relative w-full rounded-t-lg border-b">
      {/* Every control below wears the same lead — 6px, a hairline, 6px:
          13px in all — and this row is pulled left by exactly that and
          clipped 15px into itself, 4px short of where a line's first
          control begins (the site focus halo is 4px, so it stays whole).
          The lead of whichever control STARTS a line therefore falls
          outside the clip, so every wrapped row begins flush with no
          stray divider, while leads mid-line still draw the hairline
          between groups (visual review, PR #1088). */}
      <div className="-ml-[13px] flex flex-row flex-wrap items-center gap-y-1 p-1.5 [clip-path:inset(-1rem_-1rem_-1rem_15px)]">
        {/* Still a native <select> — it keeps the OS picker, the keyboard
            behaviour and the `combobox` role the tests and e2e locate by,
            and needs no extra dependency. What changes is that
            `appearance-none` takes the OS chrome OFF (the system arrow and
            the platform's own corner and background rendering, which is
            what made it the one control in this toolbar that looked
            borrowed from another program: visual review, PR #852), leaving
            the field skin below to draw the whole control. The chevron is
            then ours, in the toolbar's muted ink. */}
        <span
          className={cn(
            CONTROL_LEAD,
            "relative inline-flex items-center border-transparent",
          )}
        >
          <select
            aria-label="text style"
            // The one control here with words rather than a glyph, so it
            // wears the field skin the rest of the editor's inputs do.
            // `pr-8` is the room the chevron beside it stands in.
            className="border-input bg-popover text-foreground h-9 cursor-pointer appearance-none rounded-md border py-0 pl-2 pr-8 font-sans text-sm"
            onChange={(event) => {
              const value = event.target.value;
              const level = HEADING_LEVELS.find((l) => value === `h${l}`);
              if (level) {
                editor.chain().focus().toggleHeading({ level }).run();
              } else if (value === "p") {
                editor.chain().focus().setParagraph().run();
              }
            }}
            value={headingValue}
          >
            {/* Blocks that are neither a heading nor a paragraph (a code
                block, say) select nothing. Without a blank option to land
                on, the select would fall back to its first option and
                mislabel such a block as "Heading 1". */}
            <option value="" disabled hidden></option>
            <option value="h1">Heading 1</option>
            <option value="h2">Heading 2</option>
            <option value="h3">Heading 3</option>
            <option value="p">Paragraph</option>
          </select>
          {/* Decorative: the select it sits on is already named and
              already announces its own value, so this is hidden from
              assistive tech and transparent to the pointer — clicking the
              arrow has to open the menu, not do nothing. */}
          <ChevronDown
            aria-hidden="true"
            className="text-muted-foreground pointer-events-none absolute top-1/2 right-2 size-4 -translate-y-1/2"
          />
        </span>
        {TOOLBAR_GROUPS.map((group, idx) => (
          // A hairline before each group but the first, and the groups are
          // what the row wraps at: at 390px the toolbar breaks between
          // sentences rather than mid-word (`WorksEditorMobile.png`). The
          // first keeps the lead but not the line, so the style select
          // and the marks still read as one run.
          <div
            key={group.name}
            className={cn(
              CONTROL_LEAD,
              "flex flex-row items-center",
              idx > 0 ? "border-border" : "border-transparent",
            )}
          >
            {group.items.map((item) => (
              <ToolbarButton
                key={item.name}
                editor={editor}
                item={item}
                menu={menu}
                expanded={item.name === "link" ? linkDraft !== null : undefined}
              />
            ))}
          </div>
        ))}
      </div>
      {imageProblem && (
        // A row of its own under the toolbar, in the flow rather than
        // floating, so it can never cover the words she is writing. Same
        // filled danger colour as the link panel's refusal below.
        <div
          role="alert"
          className="bg-destructive text-destructive-foreground mx-1.5 mb-1.5 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md px-3 py-2 font-sans text-sm leading-relaxed"
        >
          <p className="min-w-0 flex-[1_1_240px]">{imageProblem}</p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setImageProblem(null)}
          >
            OK
          </Button>
        </div>
      )}
      {/* One link surface at a time: while the panel is open it holds the
          address being edited, and a bubble still showing the old one over
          the same words would only be in the way. */}
      {linkDraft === null && (
        <LinkBubbleMenu editor={editor} onEdit={openLinkPanel} />
      )}
      {linkDraft !== null && (
        // An on-demand panel hanging off the toolbar row. It sits OUTSIDE
        // the toolbar's flex row so that row cannot wrap around it, which
        // is why it positions itself against `.control-group` above.
        <form
          className="border-border bg-card absolute top-full left-2 z-2 flex max-w-[calc(100%-1rem)] flex-wrap items-center gap-2 rounded-lg border p-2 shadow-[0_4px_16px_rgba(74,62,40,0.16)]"
          onSubmit={(event) => applyLink(event, linkDraft)}
        >
          <Input
            aria-label="link url"
            // Not type="url": the extension accepts relative paths and
            // mailto: without a host, which native url validation rejects.
            type="text"
            autoFocus
            // `min-w-0` lets the field shrink inside the flex row instead
            // of pushing the panel past the editor's width at 390px.
            className="h-9 w-auto min-w-0 flex-[1_1_220px]"
            value={linkDraft}
            onChange={(event) => {
              setLinkDraft(event.target.value);
              setLinkError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                toggleLinkPanel();
              }
            }}
            placeholder="https://"
          />
          <Button type="submit" size="sm">
            apply
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={toggleLinkPanel}
          >
            cancel
          </Button>
          {linkError && (
            // A full-width row under the field, in the admin's one danger
            // colour — the same statement the error toasts and the
            // outlined Delete make, in the shape a popover can afford.
            <p
              className="bg-destructive text-destructive-foreground basis-full rounded-md px-2 py-1.5 font-sans text-xs [overflow-wrap:anywhere]"
              role="alert"
            >
              {linkError}
            </p>
          )}
        </form>
      )}
    </div>
  );
};

export function Tiptap({
  content,
  setContent,
  onAddImage,
}: {
  content: string;
  setContent: (content: string) => void;
  onAddImage: (image: File, id: string) => void;
}) {
  const editor = useEditor({
    // Tiptap 3 stopped re-rendering the React tree on every transaction.
    // The toolbar reads isActive() straight off the editor during render,
    // so without this the buttons and the block-style select freeze at
    // whatever the document looked like when the editor was created.
    shouldRerenderOnTransaction: true,
    extensions: [
      // StarterKit already bundles Document, ListItem, Dropcursor and —
      // since Tiptap 3 — Link; registering any of them again triggers
      // Tiptap's duplicate-extension warning.
      StarterKit.configure({
        // Underline is one of Tiptap 3's StarterKit additions and stays
        // off (#671): underlined text that isn't a link reads as a
        // mistake on the web, so there is no toolbar button for it —
        // which would leave a stored <u> parsed as a mark with no way to
        // take it off again.
        underline: false,
        // TrailingNode, by contrast, is on (#671): it keeps an empty
        // paragraph after a document that ends in an image or a list, so
        // the cursor can get past one and the writing can carry on.
        // The paragraph is settled in silently as the editor opens (see
        // onCreate below), so an untouched old post that ends that way
        // is saved exactly as loaded; once she genuinely edits it, the
        // paragraph goes into the stored HTML with the rest — accepted,
        // since the alternative is a trailing image she cannot type below.
        link: {
          // Link defaults to opening its href on click, and since its
          // other default puts target="_blank" on every anchor, clicking
          // a link in the editor opened a new tab instead of putting the
          // cursor in the text — so editing a link's wording meant
          // clicking beside it. Only the click behaviour is overridden
          // here: target="_blank" is what the published post wants, so
          // the rest of HTMLAttributes stays as it is.
          openOnClick: false,
        },
      }),
      Image.configure({
        HTMLAttributes: {
          className: "blog-post-image",
        },
      }),
      TextAlign.configure({
        types: ["heading", "paragraph"],
      }),
    ],
    content: content,
    // ProseMirror keeps the caret in view itself, against the scroller's
    // edge — which is under the pinned Save/Close strip (#796). Pushing
    // the top threshold and margin past the strip keeps the caret on paper
    // while she arrows or types her way back up a long post. The other
    // three sides keep ProseMirror's defaults (0 threshold, 5px margin).
    editorProps: {
      scrollThreshold: {
        top: PINNED_CONTROLS_CLEARANCE,
        right: 0,
        bottom: 0,
        left: 0,
      },
      scrollMargin: {
        top: PINNED_CONTROLS_CLEARANCE,
        right: 5,
        bottom: 5,
        left: 5,
      },
    },
    // TrailingNode only appends its paragraph on the editor's first
    // transaction — which used to be her first click, so merely opening an
    // old post ending in a list, heading or image reported changed content
    // and the page asked her to save a post she never touched (#962). One
    // empty transaction here settles it as the editor opens instead:
    // preventUpdate keeps it out of onUpdate (so out of setContent) and
    // addToHistory keeps it out of Ctrl+Z. A post that needs no paragraph
    // is left exactly as it was.
    onCreate: ({ editor }) => {
      editor.view.dispatch(
        editor.state.tr
          .setMeta("preventUpdate", true)
          .setMeta("addToHistory", false),
      );
    },
    onUpdate: ({ editor }) => {
      const html = editor.getHTML();
      setContent(html);
    },
  });

  return (
    // The writing surface: the boards' field skin, sized like one — the
    // toolbar along its top and the post below it (`WorksEditor.png`).
    // `min-h` with no max, so a short post still gets a surface worth
    // writing in and a long one grows the card; `.admin-content` is the
    // admin's one scroll container.
    //
    // `tiptap-container` is NOT styling — it is how the admin e2e journeys
    // find the prose area (`.tiptap-container .ProseMirror`), the same
    // convention `data-editor` and `control-group` document.
    <div className="tiptap-container border-input bg-popover flex min-h-[350px] w-full flex-col items-start justify-start rounded-lg border">
      <MenuBar editor={editor} onAddImage={onAddImage} />
      {/* This div is where the bubble-menu plugin appends the link bubble
          (`view.dom.parentElement`), and the bubble is `position:
          absolute`. `relative` makes this div its containing block, so the
          bubble scrolls with the post inside `.admin-content` instead of
          staying put against the page until the next keystroke (#700).
          Nothing between here and `.admin-content` may become
          `overflow: hidden`/`clip`, or the bubble would be cut off at the
          card's edge (pinned by test/design/link-bubble-clipping.test.ts).
          The bubble hangs below its link (#989), so it only
          reaches the toolbar when flip finds no room below and puts it
          above; no z-index or isolate here, so even then it paints over
          the toolbar rather than under it. */}
      <EditorContent
        editor={editor}
        className="editor relative w-full flex-1"
      />
    </div>
  );
}
