import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HomePageEditor } from "./home-page-editor";
import { ImageService } from "@kari/shared/services/images";
import {
  UPLOAD_TOO_LARGE_MESSAGE,
  UploadTooLargeError,
} from "@kari/shared/utils/upload-size";
import { HomePageService } from "@kari/shared/services/home-page";
import {
  answerNo,
  answerYes,
  navigateInTest,
  renderAdminPage,
  waitUntilClean,
} from "../admin-ui-test-helpers";
import { SAVE_FAILED_MESSAGE } from "../save-failure";
import { AdminUiProvider } from "../admin-ui-provider";
import { HomePageData } from "@kari/shared/models";

vi.mock("@kari/shared/services/images", () => ({
  ImageService: {
    upload: vi.fn(),
  },
}));

vi.mock("@kari/shared/services/home-page", () => ({
  HomePageService: {
    getFromApi: vi.fn(),
    update: vi.fn(),
  },
}));

vi.mock("../hooks/use-admin-token", () => import("../hooks/mock-admin-token"));

// The page greets whoever is signed in; the real hook reads Auth0, which
// these tests do not mount. greeting.test.ts covers what the greeting says.
vi.mock("../auth/use-admin-account", () => ({
  useAdminAccount: () => ({
    name: "Kari Davidson",
    initial: "K",
    signOut: vi.fn(),
  }),
}));

// The editor mounts at /admin/home; the hook behind the unsaved-changes
// guard needs a data router, and the /admin/:section pattern also matches
// /admin/haiku, giving the guard tests somewhere to navigate to.
function renderPage() {
  return renderAdminPage(<HomePageEditor />, "/:section", "/home");
}

// Renders the editor and picks a replacement photo — the state right
// before the user hits save.
async function renderAndPickImage() {
  const utils = renderPage();
  const { container, adminUi } = utils;
  const notify = adminUi.notify;
  await screen.findByDisplayValue("hello");
  const input = container.querySelector('input[type="file"]');
  fireEvent.change(input as HTMLInputElement, {
    target: {
      files: [new File(["img"], "next.png", { type: "image/png" })],
    },
  });
  return { ...utils, notify };
}

beforeEach(() => {
  vi.mocked(HomePageService.getFromApi).mockResolvedValue({
    photo: "old.png",
    blurb: "hello",
  });
  vi.mocked(HomePageService.update).mockResolvedValue(undefined);
  vi.mocked(ImageService.upload).mockResolvedValue("new.png");
  // PhotoPicker needs an object URL for the preview of the freshly picked
  // file; spy on the setup.ts polyfill so restoreAllMocks undoes this.
  vi.spyOn(window.URL, "createObjectURL").mockReturnValue("blob:preview");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("HomePageEditor initial load", () => {
  it("loads once on mount, not again as she edits", async () => {
    // The load effect lists its dependencies honestly instead of
    // suppressing exhaustive-deps; they are all identity-stable, so the
    // re-renders an edit causes must not refetch (#1067).
    renderPage();
    const blurb = await screen.findByLabelText("Your welcome text");

    fireEvent.change(blurb, { target: { value: "hello again" } });
    expect(await screen.findByDisplayValue("hello again")).toBeInTheDocument();

    expect(HomePageService.getFromApi).toHaveBeenCalledTimes(1);
  });

  it("shows a load error instead of an empty editor when the load fails", async () => {
    vi.mocked(HomePageService.getFromApi).mockRejectedValueOnce(
      new Error("network down"),
    );

    renderPage();

    expect(
      await screen.findByText("Failed to load home page data."),
    ).toBeInTheDocument();
    // Never show an empty editor after a failed load — saving it would
    // overwrite the real data.
    expect(
      screen.queryByLabelText("Your welcome text"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Save")).not.toBeInTheDocument();
    // But the page still greets her, as it does in every other state.
    expect(
      screen.getByRole("heading", {
        name: /^Good (morning|afternoon|evening), Kari$/,
      }),
    ).toBeInTheDocument();
  });

  it("greets her by name and labels both of its fields", async () => {
    renderPage();

    // Which greeting depends on the hour the test runs at; that it greets
    // HER is the part this page owns (greeting.test.ts pins the wording).
    expect(
      await screen.findByRole("heading", {
        name: /^Good (morning|afternoon|evening), Kari$/,
      }),
    ).toBeInTheDocument();
    expect(screen.getByText("Your photo")).toBeInTheDocument();
    // Wired to the textarea, not merely sitting above it.
    expect(screen.getByLabelText("Your welcome text")).toHaveValue("hello");
    // Save says what it will do before she presses it.
    expect(
      screen.getByText("Changes appear on your site once you save."),
    ).toBeInTheDocument();
  });

  it("shows no editor until its data has arrived", async () => {
    // Its starting state is an empty photo and blurb; drawn before the
    // load answers, that is an empty editor she could save over the real
    // home page with.
    let answer!: (data: HomePageData) => void;
    vi.mocked(HomePageService.getFromApi).mockReturnValueOnce(
      new Promise((resolve) => (answer = resolve)),
    );

    renderPage();

    expect(screen.queryByText("Save")).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText("Your welcome text"),
    ).not.toBeInTheDocument();
    // But the greeting is already there, as the list pages' titles are
    // while they load (#1297).
    expect(
      screen.getByRole("heading", {
        name: /^Good (morning|afternoon|evening), Kari$/,
      }),
    ).toBeInTheDocument();
    answer({ photo: "old.png", blurb: "hello" });
    expect(await screen.findByDisplayValue("hello")).toBeInTheDocument();
  });

  it("keeps the greeting on screen while a retry is in flight", async () => {
    // Retry clears the failure before the second load answers; the
    // greeting must not drop out for that window (#1297).
    vi.mocked(HomePageService.getFromApi).mockRejectedValueOnce(
      new Error("network down"),
    );
    let answer!: (data: HomePageData) => void;
    vi.mocked(HomePageService.getFromApi).mockReturnValueOnce(
      new Promise((resolve) => (answer = resolve)),
    );

    renderPage();
    await userEvent.click(await screen.findByText("Retry"));

    expect(
      screen.queryByText("Failed to load home page data."),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Save")).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", {
        name: /^Good (morning|afternoon|evening), Kari$/,
      }),
    ).toBeInTheDocument();
    answer({ photo: "old.png", blurb: "hello" });
    expect(await screen.findByDisplayValue("hello")).toBeInTheDocument();
  });

  it("retries the load and recovers when Retry is clicked", async () => {
    vi.mocked(HomePageService.getFromApi).mockRejectedValueOnce(
      new Error("network down"),
    );

    renderPage();
    await userEvent.click(await screen.findByText("Retry"));

    expect(await screen.findByDisplayValue("hello")).toBeInTheDocument();
    expect(HomePageService.getFromApi).toHaveBeenCalledTimes(2);
  });
});

describe("HomePageEditor photo replacement", () => {
  it("keeps the editor in place under the overlay while it saves", async () => {
    // The real provider, so its one isLoading flag goes up for the save
    // the way it does in the admin. Unmounting the form under it threw
    // away her scroll position and reloaded the preview (#997).
    let finishUpload!: (name: string) => void;
    vi.mocked(ImageService.upload).mockReturnValueOnce(
      new Promise((resolve) => (finishUpload = resolve)),
    );
    const { container } = renderAdminPage(
      <AdminUiProvider>
        <HomePageEditor />
      </AdminUiProvider>,
      "/:section",
      "/home",
    );
    const blurb = await screen.findByDisplayValue("hello");
    fireEvent.change(
      container.querySelector('input[type="file"]') as HTMLInputElement,
      {
        target: {
          files: [new File(["img"], "next.png", { type: "image/png" })],
        },
      },
    );

    fireEvent.click(screen.getByText("Save"));

    await waitFor(() =>
      expect(document.querySelector(".admin-loading")).toBeInTheDocument(),
    );
    expect(blurb).toBeInTheDocument();
    finishUpload("new.png");
    await waitFor(() =>
      expect(document.querySelector(".admin-loading")).not.toBeInTheDocument(),
    );
    // The same element, not a fresh copy remounted after the save.
    expect(screen.getByDisplayValue("hello")).toBe(blurb);
  });

  it("keeps the old photo when saving the JSON fails", async () => {
    vi.mocked(HomePageService.update).mockRejectedValueOnce(
      new Error("Failed to save home page data (HTTP 500)"),
    );
    const { notify } = await renderAndPickImage();

    fireEvent.click(screen.getByText("Save"));

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(SAVE_FAILED_MESSAGE, "error"),
    );
    // The upload happened first and the attempted save referenced it.
    expect(ImageService.upload).toHaveBeenCalledOnce();
    expect(HomePageService.update).toHaveBeenCalledWith(
      { photo: "new.png", blurb: "hello" },
      expect.any(Function),
    );
  });

  it("keeps the old photo and skips the JSON save when the upload fails", async () => {
    vi.mocked(ImageService.upload).mockRejectedValue(
      new Error("upload failed"),
    );
    const { notify } = await renderAndPickImage();

    fireEvent.click(screen.getByText("Save"));

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(SAVE_FAILED_MESSAGE, "error"),
    );
    expect(HomePageService.update).not.toHaveBeenCalled();
  });

  it("says the photo was too big when the site refuses the upload", async () => {
    vi.mocked(ImageService.upload).mockRejectedValue(new UploadTooLargeError());
    const { notify } = await renderAndPickImage();

    fireEvent.click(screen.getByText("Save"));

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(UPLOAD_TOO_LARGE_MESSAGE, "error"),
    );
    expect(HomePageService.update).not.toHaveBeenCalled();
  });

  // ImageService.upload resolves to null rather than throwing when it has
  // no stored name to report. Treat that as a failed upload too: the JSON
  // must not be written with an empty photo reference.
  it("keeps the old photo and skips the JSON save when the upload returns no name", async () => {
    vi.mocked(ImageService.upload).mockResolvedValue(null);
    const { notify } = await renderAndPickImage();

    fireEvent.click(screen.getByText("Save"));

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(SAVE_FAILED_MESSAGE, "error"),
    );
    expect(HomePageService.update).not.toHaveBeenCalled();
  });

  it("narrates the upload as it goes", async () => {
    vi.mocked(ImageService.upload).mockImplementation(
      async (_file, _published, _token, onProgress) => {
        onProgress?.(0.4);
        onProgress?.(1);
        return "new.png";
      },
    );
    const { adminUi, notify } = await renderAndPickImage();
    adminUi.showLoading.mockClear();

    fireEvent.click(screen.getByText("Save"));

    await waitFor(() => expect(notify).toHaveBeenCalledWith("Home page saved"));
    expect(adminUi.showLoading.mock.calls.slice(0, 3)).toEqual([
      ["Updating home page data..."],
      ["Sending your photo to the site...", 0.4],
      ["Nearly there — resizing your photo for the site...", undefined],
    ]);
  });

  it("saves the new photo and leaves the replaced object in storage", async () => {
    const { notify } = await renderAndPickImage();

    fireEvent.click(screen.getByText("Save"));

    await waitFor(() => expect(notify).toHaveBeenCalledWith("Home page saved"));
    // The saved JSON references the upload, which happened first. The
    // replaced photo object is left for the cleanup sweep — it may still
    // be referenced elsewhere (e.g. as the site background).
    expect(HomePageService.update).toHaveBeenCalledWith(
      { photo: "new.png", blurb: "hello" },
      expect.any(Function),
    );
    expect(
      vi.mocked(ImageService.upload).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(HomePageService.update).mock.invocationCallOrder[0],
    );
  });
});

describe("HomePageEditor's site preview", () => {
  it("frames the public home page in preview mode", async () => {
    renderPage();
    await screen.findByDisplayValue("hello");

    expect(screen.getByTitle("Preview of your site")).toHaveAttribute(
      "src",
      "/?preview=1",
    );
  });

  it("hands the pane her unsaved blurb and her picked photo", async () => {
    const { container } = renderPage();
    await screen.findByDisplayValue("hello");
    const post = vi.fn();
    Object.defineProperty(
      screen.getByTitle("Preview of your site"),
      "contentWindow",
      { value: { postMessage: post }, configurable: true },
    );

    const file = new File(["img"], "next.png", { type: "image/png" });
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [file] },
    });
    fireEvent.change(screen.getByDisplayValue("hello"), {
      target: { value: "new words" },
    });

    await waitFor(() => expect(post).toHaveBeenCalled());
    const [message, origin] = post.mock.calls.at(-1)!;
    expect(origin).toBe(window.location.origin);
    // The stored photo id travels alongside the candidate File, so the page
    // can fall back to it when she has picked nothing.
    expect(message.overrides.homePage).toEqual({
      photo: "old.png",
      blurb: "new words",
      photoFile: file,
    });
  });
});

describe("HomePageEditor assistant context", () => {
  it("tells the helper she is on the home page, and when it is unsaved", async () => {
    const { subject } = renderPage();
    const blurb = await screen.findByDisplayValue("hello");
    // No id and no title: this is the one home page, not an item out of a
    // list, and the API's page context has a shape for exactly that.
    expect(subject.current).toEqual({ what: "home page", dirty: false });

    fireEvent.change(blurb, { target: { value: "hello again" } });
    expect(subject.current).toEqual({ what: "home page", dirty: true });
  });
});

describe("HomePageEditor unsaved-changes guard", () => {
  it("navigates away without confirmation while clean", async () => {
    const { adminUi, router } = renderPage();
    await screen.findByDisplayValue("hello");

    await navigateInTest(router, "/haiku");

    expect(router.state.location.pathname).toBe("/haiku");
    expect(adminUi.confirm).not.toHaveBeenCalled();
  });

  it("asks before discarding an edited blurb and stays on No", async () => {
    const { adminUi, router } = renderPage();
    const textarea = await screen.findByDisplayValue("hello");
    fireEvent.change(textarea, { target: { value: "changed blurb" } });

    await navigateInTest(router, "/haiku");

    expect(adminUi.confirm).toHaveBeenCalledWith(
      "You have unsaved changes. Discard them?",
      expect.any(Function),
      expect.any(Function),
    );
    await answerNo(adminUi);
    expect(router.state.location.pathname).toBe("/home");
    expect(screen.getByDisplayValue("changed blurb")).toBeInTheDocument();
  });

  it("asks before discarding a freshly picked photo and leaves on Yes", async () => {
    const { adminUi, router } = await renderAndPickImage();

    await navigateInTest(router, "/haiku");

    expect(adminUi.confirm).toHaveBeenCalledWith(
      "You have unsaved changes. Discard them?",
      expect.any(Function),
      expect.any(Function),
    );
    await answerYes(adminUi);
    expect(router.state.location.pathname).toBe("/haiku");
    expect(HomePageService.update).not.toHaveBeenCalled();
  });

  it("does not block leaving after the edits were saved", async () => {
    const { adminUi, notify, router, subject } = await renderAndPickImage();
    fireEvent.change(screen.getByDisplayValue("hello"), {
      target: { value: "changed blurb" },
    });
    fireEvent.click(screen.getByText("Save"));
    await waitFor(() => expect(notify).toHaveBeenCalledWith("Home page saved"));
    await waitUntilClean(subject);

    await navigateInTest(router, "/haiku");

    expect(router.state.location.pathname).toBe("/haiku");
    expect(adminUi.confirm).not.toHaveBeenCalled();
  });

  it("keeps guarding after a failed save", async () => {
    vi.mocked(HomePageService.update).mockRejectedValueOnce(
      new Error("Failed to save home page data (HTTP 500)"),
    );
    const { adminUi, notify, router } = await renderAndPickImage();
    fireEvent.click(screen.getByText("Save"));
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(SAVE_FAILED_MESSAGE, "error"),
    );

    await navigateInTest(router, "/haiku");

    expect(adminUi.confirm).toHaveBeenCalledWith(
      "You have unsaved changes. Discard them?",
      expect.any(Function),
      expect.any(Function),
    );
    await answerNo(adminUi);
    expect(router.state.location.pathname).toBe("/home");
  });
});
