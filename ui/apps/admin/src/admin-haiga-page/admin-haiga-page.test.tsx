import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { AdminHaigaPage } from "./admin-haiga-page";
import { Haiga } from "@kari/shared/models";
import { HaigaService } from "@kari/shared/services/haiga";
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

function renderPage(initialEntry?: string) {
  return renderAdminPage(<AdminHaigaPage />, "/haiga/:id?", initialEntry);
}

vi.mock("@kari/shared/services/haiga", () => ({
  HaigaService: {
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

// The saved haiga as it exists in the published list before the edit.
let savedHaiga: Haiga;

// Renders the page, opens the only haiga in the editor, and picks a
// replacement image file — the state right before the user hits save.
async function openEditorAndPickImage() {
  const { container, adminUi } = renderPage();
  const notify = adminUi.notify;
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  // Opening the editor is a navigation now; wait for it to render.
  await screen.findByRole("button", { name: "Save" });
  const input = container.querySelector('input[type="file"]');
  fireEvent.change(input as HTMLInputElement, {
    target: {
      files: [new File(["img"], "next.png", { type: "image/png" })],
    },
  });
  return { notify, adminUi };
}

describe("AdminHaigaPage image replacement", () => {
  beforeEach(() => {
    savedHaiga = {
      id: "h1",
      lines: [],
      publisher: "kari",
      image: "old.png",
    };
    vi.mocked(HaigaService.getListFromApi).mockResolvedValue([savedHaiga]);
    vi.mocked(HaigaService.updateList).mockResolvedValue(undefined);
    vi.mocked(ImageService.upload).mockResolvedValue("new.png");
    // PhotoPicker needs an object URL for the preview of the freshly picked
    // file; spy on the setup.ts polyfill so restoreAllMocks undoes this.
    vi.spyOn(window.URL, "createObjectURL").mockReturnValue("blob:preview");
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("narrates the upload as it goes", async () => {
    vi.mocked(ImageService.upload).mockImplementation(
      async (_file, _published, _token, onProgress) => {
        onProgress?.(0.4);
        onProgress?.(1);
        return "new.png";
      },
    );
    const { adminUi } = await openEditorAndPickImage();
    adminUi.showLoading.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(HaigaService.updateList).toHaveBeenCalled());
    // The list save that follows shows its own message; only the upload's
    // part is pinned here.
    expect(adminUi.showLoading.mock.calls.slice(0, 3)).toEqual([
      ["Uploading image..."],
      ["Sending your photo to the site...", 0.4],
      ["Nearly there — resizing your photo for the site...", undefined],
    ]);
  });

  it("keeps the old image when saving the list fails", async () => {
    vi.mocked(HaigaService.updateList).mockRejectedValue(
      new Error("PUT failed"),
    );
    const { notify } = await openEditorAndPickImage();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(SAVE_FAILED_MESSAGE, "error"),
    );
    // The replacement was uploaded before the list save was attempted.
    expect(ImageService.upload).toHaveBeenCalledOnce();
    expect(
      vi.mocked(ImageService.upload).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(HaigaService.updateList).mock.invocationCallOrder[0],
    );
    // The published list entry is untouched.
    expect(savedHaiga.image).toBe("old.png");
  });

  it("treats an empty upload result as a failed upload", async () => {
    vi.mocked(ImageService.upload).mockResolvedValue("");
    const { notify } = await openEditorAndPickImage();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(SAVE_FAILED_MESSAGE, "error"),
    );
    expect(HaigaService.updateList).not.toHaveBeenCalled();
    expect(savedHaiga.image).toBe("old.png");
  });

  it("keeps the old image and skips the list save when the upload fails", async () => {
    vi.mocked(ImageService.upload).mockRejectedValue(
      new Error("upload failed"),
    );
    const { notify } = await openEditorAndPickImage();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(SAVE_FAILED_MESSAGE, "error"),
    );
    expect(HaigaService.updateList).not.toHaveBeenCalled();
    expect(savedHaiga.image).toBe("old.png");
  });

  it("says the photo was too big when the site refuses the upload", async () => {
    vi.mocked(ImageService.upload).mockRejectedValue(new UploadTooLargeError());
    const { notify } = await openEditorAndPickImage();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(UPLOAD_TOO_LARGE_MESSAGE, "error"),
    );
    expect(HaigaService.updateList).not.toHaveBeenCalled();
    expect(savedHaiga.image).toBe("old.png");
  });

  it("saves the new image and leaves the replaced object in storage", async () => {
    const { notify } = await openEditorAndPickImage();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(notify).toHaveBeenCalledWith("Haiga saved"));
    // Saved list references the new upload, uploaded before the list save.
    expect(HaigaService.updateList).toHaveBeenCalledWith(
      [{ ...savedHaiga, image: "new.png" }],
      expect.any(Function),
    );
    expect(
      vi.mocked(ImageService.upload).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(HaigaService.updateList).mock.invocationCallOrder[0],
    );
    // The replaced image object is left for the cleanup sweep — it may
    // still be referenced elsewhere (e.g. as the site background).
    // The list entry itself was replaced, never mutated in place.
    expect(savedHaiga.image).toBe("old.png");
  });
});

describe("AdminHaigaPage deletion", () => {
  beforeEach(() => {
    savedHaiga = {
      id: "h1",
      lines: [],
      publisher: "kari",
      image: "old.png",
    };
    vi.mocked(HaigaService.getListFromApi).mockResolvedValue([savedHaiga]);
    vi.mocked(HaigaService.updateList).mockResolvedValue(undefined);
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  // Renders the page, clicks the delete control of the only haiga, and
  // confirms the deletion dialog.
  async function confirmDelete() {
    const { adminUi } = renderPage();
    const notify = adminUi.notify;
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await answerYes(adminUi);
    return { notify };
  }

  // A haiga's words live inside its artwork, so this one has no lines to
  // borrow and the dialog says so rather than quoting an empty string.
  it("uses the untitled wording for a haiga with no lines", async () => {
    const { adminUi } = renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));

    expect(adminUi.confirm).toHaveBeenCalledWith(
      "Delete this untitled haiga?",
      expect.any(Function),
      undefined,
      { destructive: true },
    );
  });

  it("names the haiga by its first line when it has one", async () => {
    vi.mocked(HaigaService.getListFromApi).mockResolvedValue([
      { ...savedHaiga, lines: ["winter moon", "over the pines"] },
    ]);
    const { adminUi } = renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));

    expect(adminUi.confirm).toHaveBeenCalledWith(
      'Delete the haiga "winter moon"?',
      expect.any(Function),
      undefined,
      { destructive: true },
    );
  });

  it("keeps the list intact when saving the shortened list fails", async () => {
    vi.mocked(HaigaService.updateList).mockRejectedValue(
      new Error("PUT failed"),
    );
    const { notify } = await confirmDelete();

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(LIST_CHANGE_FAILED_MESSAGE, "error"),
    );
    expect(
      await screen.findByRole("button", { name: "Edit" }),
    ).toBeInTheDocument();
  });

  it("saves the shortened list and leaves the image object in storage", async () => {
    const { notify } = await confirmDelete();

    await waitFor(() => expect(notify).toHaveBeenCalledWith("Haiga deleted"));
    expect(HaigaService.updateList).toHaveBeenCalledWith(
      [],
      expect.any(Function),
    );
    // The image object is left for the cleanup sweep — it may still be
    // referenced elsewhere (e.g. as the site background).
  });
});

describe("AdminHaigaPage creation", () => {
  beforeEach(() => {
    savedHaiga = {
      id: "h1",
      lines: [],
      publisher: "kari",
      image: "old.png",
    };
    vi.mocked(HaigaService.getListFromApi).mockResolvedValue([savedHaiga]);
    vi.mocked(HaigaService.updateList).mockResolvedValue(undefined);
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  // Renders the page and clicks the add-item control, so the creation
  // dialog has been handed to confirm().
  async function openCreateConfirmation() {
    const { adminUi } = renderPage();
    const notify = adminUi.notify;
    // Wait for the list to load so the saved list is deterministic.
    await screen.findByRole("button", { name: "Edit" });
    fireEvent.click(screen.getByRole("button", { name: "Add a haiga" }));
    return { notify, adminUi };
  }

  it("creates an empty haiga and opens it in the editor on Yes", async () => {
    const { notify, adminUi } = await openCreateConfirmation();
    await answerYes(adminUi);

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith("New haiga created"),
    );
    // The saved list is the existing haiga plus a fresh empty one.
    const [savedList] = vi.mocked(HaigaService.updateList).mock.calls[0] as [
      Array<Haiga>,
      TokenGetter,
    ];
    expect(savedList).toHaveLength(2);
    expect(savedList[0]).toEqual(savedHaiga);
    expect(savedList[1]).toMatchObject({
      lines: [],
      publisher: "",
      image: "",
    });
    expect(savedList[1].id).not.toBe("");
    // The new haiga is open in the editor.
    await screen.findByRole("button", { name: "Save" });
  });

  it("does nothing until the confirmation is answered", async () => {
    const { notify, adminUi } = await openCreateConfirmation();

    // The page only hands the dialog to confirm(); nothing is created
    // unless the provider runs the Yes callback.
    expect(adminUi.confirm).toHaveBeenCalledWith(
      expect.stringContaining("new empty haiga"),
      expect.any(Function),
    );
    expect(HaigaService.updateList).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("stays on the list when saving the new haiga fails", async () => {
    vi.mocked(HaigaService.updateList).mockRejectedValue(
      new Error("PUT failed"),
    );
    const { notify, adminUi } = await openCreateConfirmation();
    await answerYes(adminUi);

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(LIST_CHANGE_FAILED_MESSAGE, "error"),
    );
    // The editor must not open for a haiga that was never persisted.
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });
});

describe("AdminHaigaPage list reordering", () => {
  let secondHaiga: Haiga;

  beforeEach(() => {
    savedHaiga = {
      id: "h1",
      lines: [],
      publisher: "kari",
      image: "old.png",
    };
    secondHaiga = {
      id: "h2",
      lines: [],
      publisher: "kari",
      image: "second.png",
    };
    vi.mocked(HaigaService.getListFromApi).mockResolvedValue([
      savedHaiga,
      secondHaiga,
    ]);
    vi.mocked(HaigaService.updateList).mockResolvedValue(undefined);
  });

  async function renderList() {
    const { adminUi } = renderPage();
    const notify = adminUi.notify;
    await screen.findAllByRole("button", { name: "Edit" });
    return { notify };
  }

  it("saves the reordered list on move down", async () => {
    const { notify } = await renderList();
    // Only the first item has a move-down control.
    fireEvent.click(screen.getByRole("button", { name: "Move down" }));

    await waitFor(() => expect(notify).toHaveBeenCalledWith("Order updated"));
    expect(HaigaService.updateList).toHaveBeenCalledWith(
      [secondHaiga, savedHaiga],
      expect.any(Function),
    );
  });

  it("saves the reordered list on move up", async () => {
    const { notify } = await renderList();
    // Only the second item has a move-up control.
    fireEvent.click(screen.getByRole("button", { name: "Move up" }));

    await waitFor(() => expect(notify).toHaveBeenCalledWith("Order updated"));
    expect(HaigaService.updateList).toHaveBeenCalledWith(
      [secondHaiga, savedHaiga],
      expect.any(Function),
    );
  });
});

describe("AdminHaigaPage search", () => {
  beforeEach(() => {
    vi.mocked(HaigaService.getListFromApi).mockResolvedValue([
      {
        id: "h1",
        lines: ["old pond", "a frog"],
        publisher: "kari",
        image: "a.png",
      },
      { id: "h2", lines: ["summer grass"], publisher: "other", image: "b.png" },
    ]);
  });

  it("filters by joined lines and publisher", async () => {
    renderPage();
    const search = await screen.findByRole("searchbox", {
      name: "Search haiga",
    });
    // Haiga rows only show the publisher (the lines live in the image),
    // but the lines are still searchable.
    fireEvent.change(search, { target: { value: "pond a frog" } });
    expect(screen.getByText("kari")).toBeInTheDocument();
    expect(screen.queryByText("other")).toBeNull();
    fireEvent.change(search, { target: { value: "OTHER" } });
    expect(screen.queryByText("kari")).toBeNull();
    expect(screen.getByText("other")).toBeInTheDocument();
  });
});

describe("AdminHaigaPage list rows", () => {
  // The artwork IS the content of a haiga, so the row's picture has to
  // carry the words that live inside it — the lines field feeds the alt
  // and nothing else.
  it("describes each row's artwork with the haiga's lines", async () => {
    vi.mocked(HaigaService.getListFromApi).mockResolvedValue([
      {
        id: "h1",
        lines: ["old pond", "a frog jumps in"],
        publisher: "kari",
        image: "a.png",
      },
    ]);
    renderPage();

    const thumbnail = await screen.findByRole("img", {
      name: "old pond, a frog jumps in",
    });
    expect(thumbnail).toHaveAttribute("src", expect.stringContaining("a.png"));
  });

  // An 80px row has no use for the untouched original (up to 25 MB): it
  // asks the API for the thumb rendition, which falls back to the
  // original server-side for uploads that never got one (#837).
  it("loads each row's artwork as the small thumb rendition", async () => {
    vi.mocked(HaigaService.getListFromApi).mockResolvedValue([
      { id: "h1", lines: [], publisher: "kari", image: "a.png" },
    ]);
    renderPage();

    expect(await screen.findByRole("img", { name: "haiga" })).toHaveAttribute(
      "src",
      "https://api.test.local/images/a.png?size=thumb",
    );
  });

  it("names the artwork plainly when the haiga carries no lines", async () => {
    vi.mocked(HaigaService.getListFromApi).mockResolvedValue([
      { id: "h1", lines: [], publisher: "kari", image: "a.png" },
    ]);
    renderPage();

    expect(await screen.findByRole("img", { name: "haiga" })).toBeVisible();
  });
});

describe("AdminHaigaPage load failure", () => {
  beforeEach(() => {
    savedHaiga = {
      id: "h1",
      lines: [],
      publisher: "kari",
      image: "old.png",
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("shows a retryable error instead of an empty editable list", async () => {
    vi.mocked(HaigaService.getListFromApi)
      .mockRejectedValueOnce(new Error("GET failed"))
      .mockResolvedValue([savedHaiga]);
    renderPage();

    await screen.findByText("Failed to load haiga.");
    // No editable list — saving one would overwrite the real data.
    expect(screen.queryByRole("button", { name: "Add a haiga" })).toBeNull();
    expect(screen.queryByRole("searchbox")).toBeNull();
    // But the page still says where she is.
    expect(screen.getByRole("heading", { name: "Haiga" })).toBeInTheDocument();

    // Retry reloads and shows the list.
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("button", { name: "Edit" });
  });
});

describe("AdminHaigaPage assistant context", () => {
  beforeEach(() => {
    savedHaiga = {
      id: "h1",
      lines: ["first light"],
      publisher: "kari",
      image: "old.png",
    };
    vi.mocked(HaigaService.getListFromApi).mockResolvedValue([savedHaiga]);
    vi.spyOn(window.URL, "createObjectURL").mockReturnValue("blob:preview");
  });

  it("tells the helper which haiga is open, and that a new picture is unsaved", async () => {
    const { subject, container } = renderPage();
    expect(subject.current).toEqual({});

    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    await screen.findByRole("button", { name: "Save" });
    expect(subject.current).toEqual({
      what: "haiga",
      id: "h1",
      title: "first light",
      dirty: false,
    });

    // A picked-but-unuploaded picture is an unsaved change like any other.
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [new File(["img"], "next.png", { type: "image/png" })] },
    });
    expect(subject.current.dirty).toBe(true);
  });
});

describe("AdminHaigaPage routing", () => {
  beforeEach(() => {
    savedHaiga = {
      id: "h1",
      lines: [],
      publisher: "kari",
      image: "old.png",
    };
    vi.mocked(HaigaService.getListFromApi).mockResolvedValue([savedHaiga]);
    vi.mocked(HaigaService.updateList).mockResolvedValue(undefined);
    vi.spyOn(window.URL, "createObjectURL").mockReturnValue("blob:preview");
  });

  it("opens the editor at /admin/haiga/:id when editing", async () => {
    const { router } = renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    await screen.findByRole("button", { name: "Save" });

    expect(router.state.location.pathname).toBe("/haiga/h1");
  });

  it("opens the editor directly from an editor URL", async () => {
    renderPage("/haiga/h1");

    expect(
      await screen.findByRole("button", { name: "Save" }),
    ).toBeInTheDocument();
  });

  it("falls back to the list for an unknown editor URL", async () => {
    const { router } = renderPage("/haiga/no-such-id");

    expect(
      await screen.findByRole("button", { name: "Edit" }),
    ).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe("/haiga"));
  });

  it("returns to the list on browser back", async () => {
    const { router } = renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    await screen.findByRole("button", { name: "Save" });

    await navigateInTest(router, -1);

    expect(
      await screen.findByRole("button", { name: "Edit" }),
    ).toBeInTheDocument();
  });

  it("keeps the search filter through the editor round trip", async () => {
    const { router } = renderPage("/haiga?q=kari");

    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    await screen.findByRole("button", { name: "Save" });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    // Back on the list she was looking at, filter and all.
    expect(
      await screen.findByRole("button", { name: "Edit" }),
    ).toBeInTheDocument();
    expect(router.state.location.search).toBe("?q=kari");
  });

  it("treats a freshly picked image as unsaved changes on Close", async () => {
    const { container, adminUi } = renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    await screen.findByRole("button", { name: "Save" });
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

  it("closes to the list without confirmation while clean", async () => {
    const { adminUi, router } = renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    await screen.findByRole("button", { name: "Save" });

    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    expect(
      await screen.findByRole("button", { name: "Edit" }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/haiga");
    expect(adminUi.confirm).not.toHaveBeenCalled();
  });
});

describe("AdminHaigaPage before the list has loaded", () => {
  it("keeps a deep link through a failed load and opens it on Retry", () =>
    expectDeepLinkSurvivesFailedLoad(
      <AdminHaigaPage />,
      "/haiga/:id?",
      "/haiga/h1",
      () =>
        vi
          .mocked(HaigaService.getListFromApi)
          .mockRejectedValueOnce(new Error("GET failed"))
          .mockResolvedValueOnce([
            { id: "h1", lines: [], publisher: "kari", image: "old.png" },
          ]),
    ));

  it("does not call the section empty while the list is loading", () =>
    expectNoEmptyClaimWhileLoading(
      <AdminHaigaPage />,
      "/haiga/:id?",
      (load) => vi.mocked(HaigaService.getListFromApi).mockReturnValue(load),
      "No haiga yet. Add your first one.",
    ));
});
