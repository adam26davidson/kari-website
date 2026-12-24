import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { useAdminUi } from "./admin-ui-context";
import { AdminUiProvider } from "./admin-ui-provider";
import { deleteConfirmationMessage } from "./delete-confirmation";

// The two callbacks a confirmation carries, as spies rather than as toasts.
// Sonner's store is a module singleton, so a toast raised in one test is
// still in it when the next one mounts a fresh Toaster — which would make
// "onYes never ran" pass or fail on what the previous test did.
const onYes = vi.fn();
const onNo = vi.fn();

beforeEach(() => {
  onYes.mockReset();
  onNo.mockReset();
});

// The worst name a delete confirmation can quote: her own text, as long as
// deleteConfirmationMessage lets it be, with no space anywhere in it (a
// pasted URL or filename). With the browser's default `overflow-wrap:
// normal` a run like this sets the title's min-content width and spills out
// past the dialog card, at 390px and at desktop width alike (#773).
const LONG_UNBROKEN_NAME = "W".repeat(60);
const LONG_NAME_MESSAGE = deleteConfirmationMessage(
  "other works item",
  LONG_UNBROKEN_NAME,
);

// A consumer exposing every context function as a button, so the tests
// drive the provider exactly the way the admin pages do.
function Consumer() {
  const { isLoading, showLoading, hideLoading, confirm, notify } = useAdminUi();
  return (
    <div>
      <div>isLoading: {String(isLoading)}</div>
      <button onClick={() => showLoading("Working...")}>show-loading</button>
      <button onClick={() => showLoading("Sending...", 0.4)}>
        show-progress
      </button>
      <button onClick={() => hideLoading()}>hide-loading</button>
      <button onClick={() => confirm("Really do it?", onYes)}>ask</button>
      <button onClick={() => confirm("Discard changes?", onYes, onNo)}>
        ask-with-no
      </button>
      <button onClick={() => confirm(LONG_NAME_MESSAGE, onYes)}>
        ask-about-long-name
      </button>
      <button
        onClick={() =>
          confirm("Delete it?", onYes, undefined, { destructive: true })
        }
      >
        ask-destructive
      </button>
      <button onClick={() => notify("saved")}>notify-success</button>
      <button onClick={() => notify("broke", "error")}>notify-error</button>
    </div>
  );
}

function renderProvider() {
  const user = userEvent.setup();
  render(
    <AdminUiProvider>
      <Consumer />
    </AdminUiProvider>,
  );
  return {
    user,
    /** Press one of the consumer's buttons by its label. */
    press: (label: string) => user.click(screen.getByText(label)),
  };
}

describe("AdminUiProvider loading overlay", () => {
  it("shows the message while loading and hides it after", async () => {
    const { press } = renderProvider();
    expect(screen.getByText("isLoading: false")).toBeInTheDocument();

    await press("show-loading");
    expect(screen.getByText("Working...")).toBeInTheDocument();
    expect(screen.getByText("isLoading: true")).toBeInTheDocument();

    await press("hide-loading");
    expect(screen.queryByText("Working...")).toBeNull();
    expect(screen.getByText("isLoading: false")).toBeInTheDocument();
  });

  // `.admin-loading` is what e2e/helpers.ts waits to disappear before it
  // asserts on a list, so it is a contract rather than a leftover class.
  it("marks the overlay with the class the e2e suite waits on", async () => {
    const { press } = renderProvider();
    await press("show-loading");
    expect(document.querySelector(".admin-loading")).not.toBeNull();
  });

  it("passes a progress fraction through to the overlay, and drops it after", async () => {
    const { press } = renderProvider();

    await press("show-progress");
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "40",
    );

    // A later wait with no fraction is of unknown length: no stale bar.
    await press("show-loading");
    expect(screen.getByText("Working...")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });
});

describe("AdminUiProvider confirmation dialog", () => {
  it("runs onYes and closes on Yes", async () => {
    const { user, press } = renderProvider();
    await press("ask");
    expect(screen.getByText("Really do it?")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Yes" }));

    expect(screen.queryByText("Really do it?")).toBeNull();
    expect(onYes).toHaveBeenCalledOnce();
  });

  it("closes without running onYes on No", async () => {
    const { user, press } = renderProvider();
    await press("ask");

    await user.click(screen.getByRole("button", { name: "No" }));

    expect(screen.queryByText("Really do it?")).toBeNull();
    expect(onYes).not.toHaveBeenCalled();
  });

  it("runs onNo (when given) and closes on No", async () => {
    const { user, press } = renderProvider();
    await press("ask-with-no");

    await user.click(screen.getByRole("button", { name: "No" }));

    expect(screen.queryByText("Discard changes?")).toBeNull();
    expect(onNo).toHaveBeenCalledOnce();
    expect(onYes).not.toHaveBeenCalled();
  });

  // `.admin-button` on both answers is what `confirmDialog` in
  // e2e/helpers.ts clicks them by; it styles nothing, so no other
  // assertion here would notice it going.
  it("marks both answers with the class the e2e helper clicks", async () => {
    const { press } = renderProvider();
    await press("ask");

    for (const label of ["Yes", "No"]) {
      expect(screen.getByRole("button", { name: label })).toHaveClass(
        "admin-button",
      );
    }
  });

  it("does not run onNo on Yes", async () => {
    const { user, press } = renderProvider();
    await press("ask-with-no");

    await user.click(screen.getByRole("button", { name: "Yes" }));

    expect(onYes).toHaveBeenCalledOnce();
    expect(onNo).not.toHaveBeenCalled();
  });

  // Backing out with Escape is the same answer as No, and it has to RUN
  // onNo rather than merely close: the unsaved-changes guard leaves the
  // navigation blocked until it is told which way the question went.
  it("treats Escape as No", async () => {
    const { user, press } = renderProvider();
    await press("ask-with-no");

    await user.keyboard("{Escape}");

    expect(screen.queryByText("Discard changes?")).toBeNull();
    expect(onNo).toHaveBeenCalledOnce();
  });

  it("survives Escape on a confirmation that was given no onNo", async () => {
    const { user, press } = renderProvider();
    await press("ask");

    await user.keyboard("{Escape}");

    expect(screen.queryByText("Really do it?")).toBeNull();
    expect(onYes).not.toHaveBeenCalled();
  });

  // A real alert dialog, not a div that looks like one: the role is what
  // makes a screen reader interrupt with it, and the question is what it
  // announces.
  it("is an alert dialog named by the question it asks", async () => {
    const { press } = renderProvider();
    await press("ask");

    expect(
      screen.getByRole("alertdialog", { name: "Really do it?" }),
    ).toBeInTheDocument();
  });

  // Radix moves focus into an alert dialog by focusing whatever its Cancel
  // primitive registered — so if No is not rendered THROUGH that primitive,
  // focus stays on the control that opened the dialog: behind the overlay,
  // inside the region Radix has just marked aria-hidden. A keyboard user who
  // pressed Enter on a row's Delete would then re-fire Delete with their next
  // Enter instead of answering the question in front of them.
  it("moves focus to No when the dialog opens", async () => {
    const { press } = renderProvider();
    await press("ask");

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "No" })).toHaveFocus();
    });
  });

  // The other half of the same contract: the answer a stray Enter gives has
  // to be the safe one, and it has to RUN onNo like any other No.
  it("answers No when Enter is pressed straight after opening", async () => {
    const { user, press } = renderProvider();
    await press("ask-with-no");
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "No" })).toHaveFocus();
    });

    await user.keyboard("{Enter}");

    expect(screen.queryByText("Discard changes?")).toBeNull();
    expect(onNo).toHaveBeenCalledOnce();
    expect(onYes).not.toHaveBeenCalled();
  });

  // The e2e journeys answer every delete through `.admin-confirmation`, and
  // click Yes/No inside it by `.admin-button`.
  it("keeps the hooks the e2e journeys answer it through", async () => {
    const { press } = renderProvider();
    await press("ask");

    const dialog = document.querySelector(".admin-confirmation");
    expect(dialog).not.toBeNull();
    expect(
      [...dialog!.querySelectorAll(".admin-button")].map((b) => b.textContent),
    ).toEqual(["No", "Yes"]);
  });

  // A delete's Yes is the destructive choice, so it must not wear the
  // filled green the dialog's other questions (and Save) give it: it takes
  // the list rows' outlined maroon instead (#1281). jsdom applies no
  // Tailwind, so these pin the recipe's own marker classes.
  it("draws Yes in the outlined destructive style when asked to", async () => {
    const { press } = renderProvider();
    await press("ask-destructive");

    const yes = screen.getByRole("button", { name: "Yes" });
    expect(yes).toHaveClass("border-destructive", "text-destructive");
    expect(yes).not.toHaveClass("bg-primary");
    expect(yes).not.toHaveClass("bg-destructive");
  });

  it("keeps the filled primary Yes for an ordinary question", async () => {
    const { press } = renderProvider();
    await press("ask");

    const yes = screen.getByRole("button", { name: "Yes" });
    expect(yes).toHaveClass("bg-primary");
    expect(yes).not.toHaveClass("text-destructive");
  });

  // Restyling Yes must not move the safe answer: No still takes focus,
  // and the labels and their order stay as they are.
  it("still focuses No on a destructive question", async () => {
    const { user, press } = renderProvider();
    await press("ask-destructive");

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "No" })).toHaveFocus();
    });
    expect(screen.getByRole("button", { name: "No" })).toHaveClass("bg-card");
    await user.keyboard("{Enter}");
    expect(onYes).not.toHaveBeenCalled();
    expect(screen.queryByText("Delete it?")).toBeNull();
  });

  // The question quotes unvetted user text, so the title has to wrap a run
  // with no spaces in it rather than let it overflow the card. jsdom does no
  // layout and applies no Tailwind, so this pins the utility that does the
  // wrapping in a browser; #813 dropped the legacy rule that used to, and
  // nothing noticed.
  it("wraps a long unbroken item name inside the dialog", async () => {
    const { press } = renderProvider();
    await press("ask-about-long-name");

    const title = screen.getByText(LONG_NAME_MESSAGE);
    expect(title.textContent).toContain(LONG_UNBROKEN_NAME);
    expect(
      screen.getByRole("alertdialog", { name: LONG_NAME_MESSAGE }),
    ).toContainElement(title);
    expect(title).toHaveClass("[overflow-wrap:anywhere]");
  });
});

describe("AdminUiProvider toast", () => {
  it("shows a success toast", async () => {
    const { press } = renderProvider();
    await press("notify-success");
    expect(await screen.findByText("saved")).toBeInTheDocument();
  });

  it("shows an error toast", async () => {
    const { press } = renderProvider();
    await press("notify-error");
    expect(await screen.findByText("broke")).toBeInTheDocument();
  });

  // A failure explains itself in a sentence or two (what happened, what to
  // do next — #830), which the 3s a "Saved" gets is too short to read.
  it("keeps an error toast up longer than a success toast", async () => {
    const success = vi.spyOn(toast, "success");
    const error = vi.spyOn(toast, "error");
    const { press } = renderProvider();

    await press("notify-success");
    await press("notify-error");

    expect(success).toHaveBeenCalledWith(
      "saved",
      expect.objectContaining({ duration: 3000 }),
    );
    expect(error).toHaveBeenCalledWith(
      "broke",
      expect.objectContaining({ duration: 8000 }),
    );
    success.mockRestore();
    error.mockRestore();
  });

  // Both toasts share one id, and sonner updates a showing toast by
  // merging the new options over the old ones — so a "Saved" that arrives
  // while a failure is still up would inherit the failure's 8s unless it
  // names its own duration. Read off sonner's store, not the call
  // arguments, because the merge is what decides how long it stays.
  it("gives a success that replaces an error the short duration", async () => {
    const { press } = renderProvider();

    await press("notify-error");
    await screen.findByText("broke");
    await press("notify-success");
    await screen.findByText("saved");

    const showing = toast
      .getToasts()
      .find((shown) => shown.id === "admin-toast");
    expect(showing).toMatchObject({ duration: 3000 });
  });

  // One toast at a time. Sonner stacks by default, and the e2e journeys
  // read a save's acknowledgement off `.admin-toast` as a SINGLE element —
  // a second toast arriving while the first is up would make that locator
  // match two and fail Playwright's strict mode.
  it("replaces the toast that is showing rather than stacking on it", async () => {
    const { press } = renderProvider();
    await press("notify-success");
    await screen.findByText("saved");

    await press("notify-error");

    await waitFor(() => {
      expect(screen.getByText("broke")).toBeInTheDocument();
    });
    expect(screen.queryByText("saved")).toBeNull();
    expect(document.querySelectorAll(".admin-toast")).toHaveLength(1);
  });
});

describe("useAdminUi", () => {
  it("throws outside an AdminUiProvider", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<Consumer />)).toThrow(
      "useAdminUi must be used inside an AdminUiProvider",
    );
  });
});
