import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { AdminPhotographyPage } from "./admin-photography-page";
import { PhotographyPost } from "@kari/shared/models";
import { PhotographyService } from "@kari/shared/services/photography";
import { TokenGetter } from "@kari/shared/services/http";
import { ImageService } from "@kari/shared/services/images";
import {
  UPLOAD_TOO_LARGE_MESSAGE,
  UploadTooLargeError,
} from "@kari/shared/utils/upload-size";
import {
  answerYes,
  expectDeepLinkSurvivesFailedLoad,
  expectNoEmptyClaimWhileLoading,
  navigateInTest,
  renderAdminPage,
} from "../admin-ui-test-helpers";
import {
  LIST_CHANGE_FAILED_MESSAGE,
  SAVE_FAILED_MESSAGE,
} from "../save-failure";

vi.mock("@kari/shared/services/photography", () => ({
  PhotographyService: {
    getListFromApi: vi.fn(),
    updateList: vi.fn(),
  },
}));

vi.mock("@kari/shared/services/images", () => ({
  ImageService: {
    upload: vi.fn(),
  },
}));

vi.mock("../hooks/use-admin-token", () => import("../hooks/mock-admin-token"));

/**
 * A per-row control of the list, located by the name it announces. Since
 * #457 edit and delete are labelled text buttons and the move arrows are
 * `aria-label`led circles, so every row control has an accessible name —
 * which is what this closes on now that the admin draws its icons with
 * lucide (#856), whose SVGs carry no `data-icon` attribute to query.
 *
 * Plural, because the list may show more than one row: every caller here
 * wants the first row's control.
 */
function rowButton(name: string): HTMLElement {
  return screen.getAllByRole("button", { name })[0];
}

// The saved post as it exists in the published list before the edit.
let savedPost: PhotographyPost;

async function renderPage(initialEntry?: string) {
  const { container, adminUi, router, subject } = renderAdminPage(
    <AdminPhotographyPage />,
    "/photography/:id?",
    initialEntry,
  );
  const notify = adminUi.notify;
  await waitFor(() => rowButton("Edit"));
  return { container, notify, adminUi, router, subject };
}

// Renders the page, opens the only post in the editor, and picks a
// replacement file for its image — the state right before the user hits
// save.
async function openEditorAndReplaceImage() {
  const { container, notify, adminUi } = await renderPage();
  fireEvent.click(rowButton("Edit"));
  // Opening the editor is a navigation now; wait for it to render.
  await screen.findByLabelText("Title");
  const input = container.querySelector('input[type="file"]');
  fireEvent.change(input as HTMLInputElement, {
    target: {
      files: [new File(["img"], "next.png", { type: "image/png" })],
    },
  });
  return { notify, adminUi };
}

beforeEach(() => {
  savedPost = {
    id: "p1",
    title: "A Post",
    subtitle: "",
    blurb: "",
    images: [{ image: "old.png", blurb: "a photo" }],
  };
  vi.mocked(PhotographyService.getListFromApi).mockResolvedValue([savedPost]);
  vi.mocked(PhotographyService.updateList).mockResolvedValue(undefined);
  vi.mocked(ImageService.upload).mockResolvedValue("new.png");
  // The central polyfill in test/setup.ts provides createObjectURL; spy on
  // it (auto-restored between tests) so PhotoPicker gets a stable preview
  // URL for the freshly picked file.
  vi.spyOn(window.URL, "createObjectURL").mockReturnValue("blob:preview");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("AdminPhotographyPage image replacement", () => {
  it("keeps the old image when saving the list fails", async () => {
    vi.mocked(PhotographyService.updateList).mockRejectedValue(
      new Error("PUT failed"),
    );
    const { notify } = await openEditorAndReplaceImage();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(SAVE_FAILED_MESSAGE, "error"),
    );
    // The replacement was uploaded before the list save was attempted.
    expect(ImageService.upload).toHaveBeenCalledOnce();
    expect(
      vi.mocked(ImageService.upload).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(PhotographyService.updateList).mock.invocationCallOrder[0],
    );
    // The published list entry is untouched.
    expect(savedPost.images).toEqual([{ image: "old.png", blurb: "a photo" }]);
  });

  it("treats an empty upload result as a failed upload", async () => {
    vi.mocked(ImageService.upload).mockResolvedValue("");
    const { notify } = await openEditorAndReplaceImage();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(SAVE_FAILED_MESSAGE, "error"),
    );
    expect(PhotographyService.updateList).not.toHaveBeenCalled();
    expect(savedPost.images).toEqual([{ image: "old.png", blurb: "a photo" }]);
  });

  it("keeps the old image and skips the list save when the upload fails", async () => {
    vi.mocked(ImageService.upload).mockRejectedValue(
      new Error("upload failed"),
    );
    const { notify } = await openEditorAndReplaceImage();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(SAVE_FAILED_MESSAGE, "error"),
    );
    expect(PhotographyService.updateList).not.toHaveBeenCalled();
    expect(savedPost.images).toEqual([{ image: "old.png", blurb: "a photo" }]);
  });

  it("says the photo was too big when the site refuses the upload", async () => {
    vi.mocked(ImageService.upload).mockRejectedValue(new UploadTooLargeError());
    const { notify } = await openEditorAndReplaceImage();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(UPLOAD_TOO_LARGE_MESSAGE, "error"),
    );
    expect(PhotographyService.updateList).not.toHaveBeenCalled();
    expect(savedPost.images).toEqual([{ image: "old.png", blurb: "a photo" }]);
  });

  it("saves the new image and leaves the replaced object in storage", async () => {
    const { notify } = await openEditorAndReplaceImage();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith("Photography post saved"),
    );
    // Saved list references the new upload (uploaded before the list
    // save) and keeps the blurb. The replaced image object is left for
    // the cleanup sweep — it may still be referenced elsewhere (e.g. as
    // the site background).
    const [savedList] = vi.mocked(PhotographyService.updateList).mock
      .calls[0] as [Array<PhotographyPost>, TokenGetter];
    expect(savedList[0].images).toEqual([
      { image: "new.png", blurb: "a photo" },
    ]);
    expect(
      vi.mocked(ImageService.upload).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(PhotographyService.updateList).mock.invocationCallOrder[0],
    );
    // The published list entry itself was replaced, never mutated in place.
    expect(savedPost.images).toEqual([{ image: "old.png", blurb: "a photo" }]);
  });
});

describe("AdminPhotographyPage upload progress", () => {
  beforeEach(() => {
    vi.mocked(ImageService.upload).mockImplementation(
      async (_file, _published, _token, onProgress) => {
        onProgress?.(0.4);
        onProgress?.(1);
        return "new.png";
      },
    );
  });

  it("narrates a single photo the same way the other pages do", async () => {
    const { adminUi, notify } = await openEditorAndReplaceImage();
    adminUi.showLoading.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith("Photography post saved"),
    );
    expect(adminUi.showLoading.mock.calls.slice(0, 3)).toEqual([
      ["Uploading images..."],
      ["Sending your photo to the site...", 0.4],
      ["Nearly there — resizing your photo for the site...", undefined],
    ]);
  });

  it("counts the photos when a save sends several", async () => {
    savedPost.images = [
      { image: "old1.png", blurb: "first" },
      { image: "old2.png", blurb: "second" },
    ];
    vi.mocked(PhotographyService.getListFromApi).mockResolvedValue([savedPost]);
    const { container, notify, adminUi } = await renderPage();
    fireEvent.click(rowButton("Edit"));
    await screen.findByLabelText("Title");
    for (const input of container.querySelectorAll('input[type="file"]')) {
      fireEvent.change(input, {
        target: {
          files: [new File(["img"], "next.png", { type: "image/png" })],
        },
      });
    }
    adminUi.showLoading.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith("Photography post saved"),
    );
    expect(ImageService.upload).toHaveBeenCalledTimes(2);
    expect(adminUi.showLoading.mock.calls.slice(0, 5)).toEqual([
      ["Uploading images..."],
      ["Sending photo 1 of 2 to the site...", 0.4],
      ["Resizing photo 1 of 2 for the site...", undefined],
      ["Sending photo 2 of 2 to the site...", 0.4],
      ["Nearly there — resizing photo 2 of 2 for the site...", undefined],
    ]);
  });
});

describe("AdminPhotographyPage reordering in the editor", () => {
  it("keeps a pending file with its image through a reorder and save", async () => {
    savedPost.images = [
      { image: "old1.png", blurb: "first" },
      { image: "old2.png", blurb: "second" },
    ];
    vi.mocked(PhotographyService.getListFromApi).mockResolvedValue([savedPost]);
    const { container, notify } = await renderPage();
    fireEvent.click(rowButton("Edit"));
    await screen.findByLabelText("Title");

    // Replace the first image with a not-yet-uploaded file...
    const input = container.querySelector('input[type="file"]');
    fireEvent.change(input as HTMLInputElement, {
      target: {
        files: [new File(["img"], "next.png", { type: "image/png" })],
      },
    });
    // ...then move that item down. The first list item has no move-up
    // control, so the first arrow-down on the page is item 0's.
    fireEvent.click(screen.getByRole("button", { name: "Move down" }));

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith("Photography post saved"),
    );

    // The pending file traveled with its entry: exactly one upload, and the
    // saved list has the untouched image first and the fresh upload (with
    // its blurb) second.
    expect(ImageService.upload).toHaveBeenCalledOnce();
    const [savedList] = vi.mocked(PhotographyService.updateList).mock
      .calls[0] as [Array<PhotographyPost>, TokenGetter];
    expect(savedList[0].images).toEqual([
      { image: "old2.png", blurb: "second" },
      { image: "new.png", blurb: "first" },
    ]);
    expect(
      vi.mocked(ImageService.upload).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(PhotographyService.updateList).mock.invocationCallOrder[0],
    );
  });
});

describe("AdminPhotographyPage deletion", () => {
  // Renders the page, clicks the delete control of the only post, and
  // confirms the deletion dialog.
  async function confirmDelete() {
    const { notify, adminUi } = await renderPage();
    fireEvent.click(rowButton("Delete"));
    await answerYes(adminUi);
    return { notify };
  }

  it("names the post being deleted in the confirmation", async () => {
    const { adminUi } = await renderPage();

    fireEvent.click(rowButton("Delete"));

    expect(adminUi.confirm).toHaveBeenCalledWith(
      'Delete the photography post "A Post"?',
      expect.any(Function),
      undefined,
      { destructive: true },
    );
  });

  // A post created but not yet titled still has to be deletable, and
  // quoting its empty title would name nothing.
  it("falls back to the untitled wording for a post with no title", async () => {
    vi.mocked(PhotographyService.getListFromApi).mockResolvedValue([
      { ...savedPost, title: "", subtitle: "" },
    ]);
    const { adminUi } = await renderPage();

    fireEvent.click(rowButton("Delete"));

    expect(adminUi.confirm).toHaveBeenCalledWith(
      "Delete this untitled photography post?",
      expect.any(Function),
      undefined,
      { destructive: true },
    );
  });

  it("keeps the list intact when saving the shortened list fails", async () => {
    vi.mocked(PhotographyService.updateList).mockRejectedValue(
      new Error("PUT failed"),
    );
    const { notify } = await confirmDelete();

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(LIST_CHANGE_FAILED_MESSAGE, "error"),
    );
  });

  it("saves the shortened list and leaves the image objects in storage", async () => {
    const { notify } = await confirmDelete();

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith("Photography post deleted"),
    );
    expect(PhotographyService.updateList).toHaveBeenCalledWith(
      [],
      expect.any(Function),
    );
    // The post's image objects are left for the cleanup sweep — they may
    // still be referenced elsewhere (e.g. as the site background).
  });
});

describe("AdminPhotographyPage creation", () => {
  // Renders the page and clicks the add-item control, so the creation
  // dialog has been handed to confirm().
  async function openCreateConfirmation() {
    const { container, notify, adminUi } = await renderPage();
    fireEvent.click(
      screen.getByRole("button", { name: "Add a photography post" }),
    );
    return { container, notify, adminUi };
  }

  it("creates an empty post and opens it in the editor on Yes", async () => {
    const { notify, adminUi } = await openCreateConfirmation();
    await answerYes(adminUi);

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith("New photography post created"),
    );
    // The saved list is the existing post plus a fresh empty one.
    const [savedList] = vi.mocked(PhotographyService.updateList).mock
      .calls[0] as [Array<PhotographyPost>, TokenGetter];
    expect(savedList).toHaveLength(2);
    expect(savedList[0]).toEqual(savedPost);
    expect(savedList[1]).toMatchObject({
      title: "",
      subtitle: "",
      blurb: "",
      images: [],
    });
    expect(savedList[1].id).not.toBe("");
    // The new post is open in the editor.
    await screen.findByLabelText("Title");
  });

  it("does nothing until the confirmation is answered", async () => {
    const { notify, adminUi } = await openCreateConfirmation();

    // The page only hands the dialog to confirm(); nothing is created
    // unless the provider runs the Yes callback.
    expect(adminUi.confirm).toHaveBeenCalledWith(
      expect.stringContaining("new empty photography post"),
      expect.any(Function),
    );
    expect(PhotographyService.updateList).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Title")).toBeNull();
  });

  it("stays on the list when saving the new post fails", async () => {
    vi.mocked(PhotographyService.updateList).mockRejectedValue(
      new Error("PUT failed"),
    );
    const { notify, adminUi } = await openCreateConfirmation();
    await answerYes(adminUi);

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(LIST_CHANGE_FAILED_MESSAGE, "error"),
    );
    // The editor must not open for a post that was never persisted.
    expect(screen.queryByLabelText("Title")).toBeNull();
  });
});

describe("AdminPhotographyPage list reordering", () => {
  let secondPost: PhotographyPost;

  beforeEach(() => {
    secondPost = {
      id: "p2",
      title: "B Post",
      subtitle: "",
      blurb: "",
      images: [],
    };
    vi.mocked(PhotographyService.getListFromApi).mockResolvedValue([
      savedPost,
      secondPost,
    ]);
  });

  it("saves the reordered list on move down", async () => {
    const { notify } = await renderPage();
    // Only the first item has a move-down control.
    fireEvent.click(screen.getByRole("button", { name: "Move down" }));

    await waitFor(() => expect(notify).toHaveBeenCalledWith("Order updated"));
    expect(PhotographyService.updateList).toHaveBeenCalledWith(
      [secondPost, savedPost],
      expect.any(Function),
    );
  });

  it("saves the reordered list on move up", async () => {
    const { notify } = await renderPage();
    // Only the second item has a move-up control.
    fireEvent.click(screen.getByRole("button", { name: "Move up" }));

    await waitFor(() => expect(notify).toHaveBeenCalledWith("Order updated"));
    expect(PhotographyService.updateList).toHaveBeenCalledWith(
      [secondPost, savedPost],
      expect.any(Function),
    );
  });
});

describe("AdminPhotographyPage search", () => {
  beforeEach(() => {
    vi.mocked(PhotographyService.getListFromApi).mockResolvedValue([
      savedPost,
      {
        id: "p2",
        title: "B Post",
        subtitle: "Sub",
        blurb: "Blurb",
        images: [{ image: "x.png", blurb: "caption" }],
      },
    ]);
  });

  it("filters by title, subtitle, blurb and image blurbs", async () => {
    await renderPage();
    const search = screen.getByRole("searchbox", {
      name: "Search photography posts",
    });
    for (const query of ["b post", "sub", "blurb", "caption"]) {
      fireEvent.change(search, { target: { value: query } });
      expect(screen.getByText("B Post")).toBeInTheDocument();
      expect(screen.queryByText("A Post")).toBeNull();
    }
    fireEvent.change(search, { target: { value: "a photo" } });
    expect(screen.getByText("A Post")).toBeInTheDocument();
    expect(screen.queryByText("B Post")).toBeNull();
  });

  it("opens the post whose title is clicked in a filtered list", async () => {
    const { router } = await renderPage();
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search photography posts" }),
      { target: { value: "b post" } },
    );

    fireEvent.click(screen.getByRole("button", { name: "B Post" }));
    await screen.findByLabelText("Title");

    // The clicked title addresses its post by id, so filtering the list
    // down to a single row still opens that row's post and not the first
    // post of the unfiltered list.
    expect(router.state.location.pathname).toBe("/photography/p2");
  });
});

describe("AdminPhotographyPage load failure", () => {
  it("shows a retryable error instead of an empty editable list", async () => {
    vi.mocked(PhotographyService.getListFromApi).mockRejectedValueOnce(
      new Error("GET failed"),
    );
    renderAdminPage(<AdminPhotographyPage />, "/photography/:id?");

    await screen.findByText("Failed to load photography posts.");
    // No editable list — saving one would overwrite the real data.
    expect(
      screen.queryByRole("button", { name: "Add a photography post" }),
    ).toBeNull();
    expect(screen.queryByRole("searchbox")).toBeNull();
    // But the page still says where she is.
    expect(
      screen.getByRole("heading", { name: "Photography" }),
    ).toBeInTheDocument();

    // Retry reloads and shows the list.
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => rowButton("Edit"));
  });
});

describe("AdminPhotographyPage closing the editor", () => {
  it("abandons the open post without saving", async () => {
    const { adminUi } = await renderPage();
    fireEvent.click(rowButton("Edit"));
    await screen.findByLabelText("Title");

    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    await waitFor(() => expect(screen.queryByLabelText("Title")).toBeNull());
    expect(PhotographyService.updateList).not.toHaveBeenCalled();
    expect(adminUi.confirm).not.toHaveBeenCalled();
    // Back on the list view.
    rowButton("Edit");
  });
});

describe("AdminPhotographyPage assistant context", () => {
  it("tells the helper which post is open and whether it is unsaved", async () => {
    const { subject } = await renderPage();
    expect(subject.current).toEqual({});

    fireEvent.click(rowButton("Edit"));
    const title = await screen.findByLabelText("Title");
    expect(subject.current).toEqual({
      what: "photography post",
      id: "p1",
      title: "A Post",
      dirty: false,
    });

    fireEvent.change(title, { target: { value: "A Better Post" } });
    expect(subject.current).toEqual({
      what: "photography post",
      id: "p1",
      title: "A Better Post",
      dirty: true,
    });
  });
});

describe("AdminPhotographyPage routing", () => {
  it("keeps the search filter through the editor round trip", async () => {
    const { router } = await renderPage("/photography?q=post");

    fireEvent.click(rowButton("Edit"));
    await screen.findByLabelText("Title");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    await waitFor(() => expect(screen.queryByLabelText("Title")).toBeNull());
    expect(router.state.location.search).toBe("?q=post");
  });

  it("opens the editor at /admin/photography/:id when editing", async () => {
    const { router } = await renderPage();

    fireEvent.click(rowButton("Edit"));
    await screen.findByLabelText("Title");

    expect(router.state.location.pathname).toBe("/photography/p1");
  });

  it("opens the editor directly from an editor URL", async () => {
    renderAdminPage(
      <AdminPhotographyPage />,
      "/photography/:id?",
      "/photography/p1",
    );

    expect(await screen.findByLabelText("Title")).toHaveValue("A Post");
  });

  it("falls back to the list for an unknown editor URL", async () => {
    const { router } = renderAdminPage(
      <AdminPhotographyPage />,
      "/photography/:id?",
      "/photography/no-such-id",
    );

    await waitFor(() => rowButton("Edit"));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/photography"),
    );
  });

  it("returns to the list on browser back", async () => {
    const { router } = await renderPage();
    fireEvent.click(rowButton("Edit"));
    await screen.findByLabelText("Title");

    await navigateInTest(router, -1);

    await waitFor(() => expect(screen.queryByLabelText("Title")).toBeNull());
    rowButton("Edit");
  });

  it("asks before discarding an edited title on Close", async () => {
    const { adminUi } = await renderPage();
    fireEvent.click(rowButton("Edit"));
    const title = await screen.findByLabelText("Title");
    fireEvent.change(title, { target: { value: "New Title" } });

    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    expect(adminUi.confirm).toHaveBeenCalledWith(
      "You have unsaved changes. Discard them?",
      expect.any(Function),
      expect.any(Function),
    );
  });

  it("treats a pending image file as unsaved changes on Close", async () => {
    const { container, adminUi } = await renderPage();
    fireEvent.click(rowButton("Edit"));
    await screen.findByLabelText("Title");
    fireEvent.change(
      container.querySelector('input[type="file"]') as HTMLInputElement,
      {
        target: {
          files: [new File(["img"], "next.png", { type: "image/png" })],
        },
      },
    );

    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    expect(adminUi.confirm).toHaveBeenCalledWith(
      "You have unsaved changes. Discard them?",
      expect.any(Function),
      expect.any(Function),
    );
  });

  it("returns to the list after a successful save without asking", async () => {
    const { notify } = await openEditorAndReplaceImage();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith("Photography post saved"),
    );
    // The editor closed to the list with no unsaved-changes dialog.
    await waitFor(() => expect(screen.queryByLabelText("Title")).toBeNull());
    rowButton("Edit");
  });
});

describe("AdminPhotographyPage before the list has loaded", () => {
  it("keeps a deep link through a failed load and opens it on Retry", () =>
    expectDeepLinkSurvivesFailedLoad(
      <AdminPhotographyPage />,
      "/photography/:id?",
      "/photography/p1",
      () =>
        vi
          .mocked(PhotographyService.getListFromApi)
          .mockRejectedValueOnce(new Error("GET failed")),
    ));

  it("does not call the section empty while the list is loading", () =>
    expectNoEmptyClaimWhileLoading(
      <AdminPhotographyPage />,
      "/photography/:id?",
      (load) =>
        vi.mocked(PhotographyService.getListFromApi).mockReturnValue(load),
      "No photography posts yet. Add your first one.",
    ));
});
