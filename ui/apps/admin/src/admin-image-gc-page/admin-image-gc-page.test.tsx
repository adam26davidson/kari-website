import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { AdminImageGcPage } from "./admin-image-gc-page";
import { GcReport, ImageService } from "@kari/shared/services/images";
import { HttpError } from "@kari/shared/services/http-error";
import { answerYes, renderWithAdminUi } from "../admin-ui-test-helpers";

vi.mock("@kari/shared/services/images", () => ({
  ImageService: {
    gc: vi.fn(),
  },
}));

vi.mock("../hooks/use-admin-token", () => import("../hooks/mock-admin-token"));

/// One image, two stored objects — the shape that made the page count
/// objects and report twice as many images as it swept (#454).
function image(id: string) {
  return {
    id,
    keys: [`images/${id}/original.png`, `images/${id}/thumb.jpg`],
  };
}

const orphans = [image("orphan-1.png"), image("orphan-2.png")];

const dryRunReport: GcReport = {
  dry_run: true,
  referenced: [image("kept-1.png"), image("kept-2.png")],
  orphaned: orphans,
  skipped_recent: [image("fresh.png")],
  deleted: [],
};

const realRunReport: GcReport = {
  ...dryRunReport,
  dry_run: false,
  deleted: orphans,
};

function renderPage() {
  const { adminUi, container } = renderWithAdminUi(<AdminImageGcPage />);
  return {
    adminUi,
    container,
    notify: adminUi.notify,
    showLoading: adminUi.showLoading,
    hideLoading: adminUi.hideLoading,
  };
}

async function clickPreview() {
  await act(async () => {
    fireEvent.click(screen.getByText("Preview cleanup"));
  });
}

/**
 * The report's one sentence, read whole.
 *
 * The summary emphasises the number that matters and the reassurance at
 * the end, so its words are spread across `<strong>`s inside the
 * paragraph. Testing Library matches a string against an element's DIRECT
 * text nodes, which would silently drop exactly those emphasised parts —
 * so the paragraph is located by its opening word and then read through
 * `textContent`, which is what she actually sees.
 */
function summaryText() {
  return screen
    .getByText(/^(Preview:|Deleted)/)
    .textContent?.replace(/\s+/g, " ")
    .trim();
}

/** The collapsible group whose header carries `title`. */
function group(title: string) {
  return screen.getByText(title).closest("details");
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("AdminImageGcPage dry run", () => {
  it("opens with the section's title and what the page is for", () => {
    renderPage();

    expect(
      screen.getByRole("heading", { level: 2, name: "Image cleanup" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Finds pictures no page of the site uses any more/),
    ).toBeInTheDocument();
  });

  it("calls the endpoint in dry-run mode and renders the report", async () => {
    vi.mocked(ImageService.gc).mockResolvedValue(dryRunReport);
    renderPage();

    await clickPreview();

    expect(ImageService.gc).toHaveBeenCalledOnce();
    expect(ImageService.gc).toHaveBeenCalledWith(true, expect.any(Function));
    // Counts are IMAGES, not the objects each image stores: five images
    // across the three categories, ten objects between them.
    expect(summaryText()).toBe(
      "Preview: 2 pictures are no longer used by any page and can be " +
        "deleted. 2 are still in use and 1 was uploaded in the last hour — " +
        "those are all kept. Nothing has been deleted yet.",
    );
    expect(screen.getByText("No longer used — would be deleted")).toBeTruthy();
    expect(screen.getByText("Still in use — kept")).toBeTruthy();
    expect(screen.getByText("Uploaded in the last hour — kept")).toBeTruthy();
    // Every image shows as a picture, one thumbnail each (#495).
    for (const id of [
      "orphan-1.png",
      "orphan-2.png",
      "kept-1.png",
      "kept-2.png",
      "fresh.png",
    ]) {
      const thumb = screen.getByAltText(id);
      expect(thumb).toHaveAttribute(
        "src",
        `https://api.test.local/images/${id}?size=thumb`,
      );
      expect(thumb).toHaveAttribute("loading", "lazy");
      expect(thumb).toHaveAttribute("decoding", "async");
    }
    // Storage keys are the code's vocabulary, not hers — the report shows
    // pictures instead (#495).
    for (const key of [
      "images/orphan-1.png/original.png",
      "images/orphan-1.png/thumb.jpg",
      "images/fresh.png/original.png",
    ]) {
      expect(screen.queryByText(key)).toBeNull();
    }
  });

  // The boards (docs/design/admin-redesign/Cleanup.png) open the group the
  // page is about and fold the two kept ones away, so what she came to
  // check is the only thing on screen — and the forty-odd "still in use"
  // thumbnails are not fetched before she asks for them.
  it("opens the unused group and leaves the kept ones folded away", async () => {
    vi.mocked(ImageService.gc).mockResolvedValue(dryRunReport);
    renderPage();

    await clickPreview();

    expect(group("No longer used — would be deleted")).toHaveAttribute("open");
    expect(group("Still in use — kept")).not.toHaveAttribute("open");
    expect(group("Uploaded in the last hour — kept")).not.toHaveAttribute(
      "open",
    );
  });

  it("counts each group beside its name", async () => {
    vi.mocked(ImageService.gc).mockResolvedValue(dryRunReport);
    renderPage();

    await clickPreview();

    expect(group("No longer used — would be deleted")?.textContent).toContain(
      "(2)",
    );
    expect(group("Uploaded in the last hour — kept")?.textContent).toContain(
      "(1)",
    );
  });

  it("shows a plain placeholder for a picture that will not load", async () => {
    vi.mocked(ImageService.gc).mockResolvedValue({
      ...dryRunReport,
      orphaned: [image("orphan-1.png")],
      referenced: [],
      skipped_recent: [],
    });
    renderPage();
    await clickPreview();

    fireEvent.error(screen.getByAltText("orphan-1.png"));

    // No broken-image icon: a quiet tile that says what happened.
    expect(screen.queryByAltText("orphan-1.png")).toBeNull();
    expect(screen.getByText("Couldn't show this picture")).toBeTruthy();
  });

  // The placeholder tells her to preview again, so previewing again has to
  // actually retry the picture: a load failure is usually a passing network
  // blip, and a tile stuck on "Couldn't show this picture" would have her
  // confirming permanent deletion of a picture the page refuses to show.
  it("retries a failed picture when a fresh report arrives", async () => {
    const oneOrphan = {
      ...dryRunReport,
      orphaned: [image("orphan-1.png")],
      referenced: [],
      skipped_recent: [],
    };
    vi.mocked(ImageService.gc).mockResolvedValue(oneOrphan);
    renderPage();
    await clickPreview();

    fireEvent.error(screen.getByAltText("orphan-1.png"));
    expect(screen.getByText("Couldn't show this picture")).toBeTruthy();

    // Same image id in the new report — the tile must still come back.
    vi.mocked(ImageService.gc).mockResolvedValue({ ...oneOrphan });
    await clickPreview();

    expect(screen.queryByText("Couldn't show this picture")).toBeNull();
    expect(screen.getByAltText("orphan-1.png")).toHaveAttribute(
      "src",
      "https://api.test.local/images/orphan-1.png?size=thumb",
    );
  });

  it("invites nothing rather than showing a blank list when a group is empty", async () => {
    vi.mocked(ImageService.gc).mockResolvedValue({
      ...dryRunReport,
      orphaned: [],
      referenced: [],
      skipped_recent: [],
    });
    renderPage();

    await clickPreview();

    expect(screen.getAllByText("Nothing here.")).toHaveLength(3);
  });

  // "1 images are no longer used" would be the plainest possible way to
  // sound like a machine, so the wording agrees with the count.
  it("says it in the singular when exactly one image is unused", async () => {
    vi.mocked(ImageService.gc).mockResolvedValue({
      ...dryRunReport,
      orphaned: [image("orphan-1.png")],
      referenced: [image("kept-1.png")],
      skipped_recent: [image("fresh-1.png"), image("fresh-2.png")],
    });
    renderPage();

    await clickPreview();

    expect(summaryText()).toBe(
      "Preview: 1 picture is no longer used by any page and can be " +
        "deleted. 1 is still in use and 2 were uploaded in the last hour — " +
        "those are all kept. Nothing has been deleted yet.",
    );
    expect(screen.getByText("Delete 1 unused image")).toBeTruthy();
  });

  it("shows no delete button when the preview finds no orphans", async () => {
    vi.mocked(ImageService.gc).mockResolvedValue({
      ...dryRunReport,
      orphaned: [],
    });
    renderPage();

    await clickPreview();

    expect(screen.queryByText(/^Delete \d/)).toBeNull();
    // Good news, said as good news rather than as "0 pictures are no
    // longer used": there is nothing for her to do here.
    expect(summaryText()).toBe(
      "Preview: every picture is still used by a page, so there is nothing " +
        "to clean up. 2 are still in use and 1 was uploaded in the last " +
        "hour — those are all kept. Nothing has been deleted.",
    );
  });

  // A sweep of an empty bucket used to recite "0 still in use, 0 uploaded
  // in the last hour and left alone" at her. There is nothing being kept,
  // so the page says nothing about keeping.
  it("leaves out the kept sentence when nothing is being kept", async () => {
    vi.mocked(ImageService.gc).mockResolvedValue({
      ...dryRunReport,
      referenced: [],
      skipped_recent: [],
    });
    renderPage();

    await clickPreview();

    expect(summaryText()).toBe(
      "Preview: 2 pictures are no longer used by any page and can be " +
        "deleted. Nothing has been deleted yet.",
    );
  });

  it("wraps the loading state around the request", async () => {
    vi.mocked(ImageService.gc).mockResolvedValue(dryRunReport);
    const { showLoading, hideLoading } = renderPage();

    await clickPreview();

    expect(showLoading).toHaveBeenNthCalledWith(
      1,
      "Previewing image cleanup...",
    );
    expect(hideLoading).toHaveBeenCalled();
  });
});

describe("AdminImageGcPage real run", () => {
  it("deletes only after explicit confirmation and shows what was deleted", async () => {
    vi.mocked(ImageService.gc).mockResolvedValue(dryRunReport);
    const { notify, adminUi } = renderPage();
    await clickPreview();

    fireEvent.click(screen.getByText("Delete 2 unused images"));

    // No deletion happens before the dialog is confirmed.
    expect(ImageService.gc).toHaveBeenCalledOnce();
    expect(ImageService.gc).toHaveBeenCalledWith(true, expect.any(Function));
    expect(adminUi.confirm).toHaveBeenCalledWith(
      expect.stringContaining("permanently delete 2 unused images"),
      expect.any(Function),
      undefined,
      { destructive: true },
    );

    vi.mocked(ImageService.gc).mockResolvedValue(realRunReport);
    await answerYes(adminUi);

    expect(ImageService.gc).toHaveBeenLastCalledWith(
      false,
      expect.any(Function),
    );
    expect(notify).toHaveBeenCalledWith("Deleted 2 unused images");
    expect(summaryText()).toBe("Deleted 2 unused images.");
    expect(screen.getByText("No longer used — deleted")).toBeTruthy();
    // Deleted pictures are gone from storage, so asking for their
    // thumbnails would only draw broken images — say so instead (#495).
    expect(screen.queryByAltText("orphan-1.png")).toBeNull();
    expect(
      screen.getByText(
        "These pictures are no longer in storage, so there is nothing left" +
          " to show.",
      ),
    ).toBeTruthy();
    // The real run replaces the preview's delete button and orphan list.
    expect(screen.queryByText("Delete 2 unused images")).toBeNull();
  });

  it("does not run the sweep until the dialog is confirmed", async () => {
    vi.mocked(ImageService.gc).mockResolvedValue(dryRunReport);
    const { adminUi } = renderPage();
    await clickPreview();

    fireEvent.click(screen.getByText("Delete 2 unused images"));

    // The page only hands the dialog to confirm(); the sweep runs only
    // when the provider invokes the Yes callback.
    expect(adminUi.confirm).toHaveBeenCalledOnce();
    expect(ImageService.gc).toHaveBeenCalledOnce();
    expect(ImageService.gc).toHaveBeenCalledWith(true, expect.any(Function));
  });
});

describe("AdminImageGcPage failures", () => {
  it("says in plain words that the preview failed and clears any stale report", async () => {
    vi.mocked(ImageService.gc).mockResolvedValue(dryRunReport);
    const { notify } = renderPage();
    await clickPreview();

    const serverError = new HttpError(
      'Image cleanup failed (HTTP 500): {"error":"Image GC aborted before' +
        ' any delete"}',
      500,
    );
    vi.mocked(ImageService.gc).mockRejectedValue(serverError);
    await clickPreview();

    // The toast says the same thing, plus the next step, for the moment
    // before she reads the page (design brief §5).
    expect(notify).toHaveBeenCalledWith(
      "Couldn't preview the cleanup — the site may be busy or offline." +
        " Try previewing again in a moment.",
      "error",
    );
    const alert = screen.getByRole("alert");
    // What happened, in her words (design brief §3, §5)...
    expect(alert.textContent).toContain(
      "Couldn't preview the cleanup — the site may be busy or offline.",
    );
    // ...and what to do next, rather than a dead end.
    expect(alert.textContent).toContain(
      "Nothing further was deleted. Try previewing again in a moment.",
    );
    // The status code and the server's own wording stay off the page; they
    // are kept for whoever debugs it, in the console.
    expect(alert.textContent).not.toMatch(/HTTP|500|GC|\{|error"/);
    expect(console.error).toHaveBeenCalledWith(serverError);
    // The admin's one danger treatment, now spelled in the migrated
    // palette's tokens rather than the legacy banner's class.
    expect(alert).toHaveClass("bg-destructive", "text-destructive-foreground");
    // The stale successful report must not remain visible as if current.
    expect(screen.queryByText(/^Preview: /)).toBeNull();
  });

  it("says in plain words that deleting failed", async () => {
    vi.mocked(ImageService.gc).mockResolvedValue(dryRunReport);
    const { adminUi, notify } = renderPage();
    await clickPreview();
    fireEvent.click(screen.getByText("Delete 2 unused images"));

    vi.mocked(ImageService.gc).mockRejectedValue(
      new HttpError(
        'Image cleanup failed (HTTP 500): {"error":"Image GC: delete failed' +
          ' partway; re-run to finish"}',
        500,
      ),
    );
    await answerYes(adminUi);

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(
      "Couldn't finish deleting the unused images — the site may be busy or" +
        " offline.",
    );
    // The API stops at the first failed delete, so earlier images may
    // already be gone: the banner must not claim nothing was deleted, and
    // says that another run finishes the job (#1049).
    expect(alert.textContent).not.toContain("Nothing further was deleted");
    expect(alert.textContent).toContain(
      "Some of the unused images may already have been deleted. Try" +
        " previewing again in a moment, then delete what is left to finish" +
        " the cleanup.",
    );
    expect(alert.textContent).not.toMatch(/HTTP|500|GC|\{|error"/);
    // Previewing again is the true next step even if some images were
    // already removed: the new preview shows what is left.
    expect(notify).toHaveBeenCalledWith(
      "Couldn't finish deleting the unused images — the site may be busy or" +
        " offline. Try previewing again in a moment.",
      "error",
    );
  });

  it("clears the error once a later run succeeds", async () => {
    vi.mocked(ImageService.gc).mockRejectedValue(new Error("network down"));
    renderPage();
    await clickPreview();
    expect(screen.getByRole("alert")).toBeTruthy();

    vi.mocked(ImageService.gc).mockResolvedValue(dryRunReport);
    await clickPreview();

    expect(screen.queryByRole("alert")).toBeNull();
    expect(summaryText()).toContain("Preview:");
  });
});
