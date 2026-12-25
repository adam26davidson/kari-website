import { useEffect, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import { useNavigate, useParams } from "react-router";
import { Haiku } from "@kari/shared/models";
import { HaikuService } from "@kari/shared/services/haiku";
import {
  moveItemByIdByOne,
  removeItemById,
} from "@kari/shared/utils/data-list-helpers";
import { HaikuEditor } from "./components/haiku-editor/haiku-editor";
import { ItemList } from "../components/item-list/item-list";
import { deleteConfirmationMessage } from "../delete-confirmation";
import { itemName } from "../item-name";
import { useAssistantSubject } from "../assistant/use-assistant-subject";
import { useAdminUi } from "../admin-ui-context";
import { useAdminList } from "../use-admin-list";
import { LIST_CHANGE_FAILED_MESSAGE } from "../save-failure";
import { useListUrls } from "../use-list-urls";
import { useUnsavedChanges } from "../use-unsaved-changes";

const LIST_PATH = "/haiku";

export function AdminHaikuPage() {
  const { confirm } = useAdminUi();
  const { id } = useParams();
  const navigate = useNavigate();
  const { listUrl, itemUrl } = useListUrls(LIST_PATH);
  const {
    list: haikuList,
    loaded,
    loadFailed,
    load,
    saveList,
  } = useAdminList<Haiku>({
    noun: "haiku",
    getList: HaikuService.getListFromApi,
    updateList: HaikuService.updateList,
  });
  const [openHaiku, setOpenHaiku] = useState<Haiku | null>(null);

  // The editor is URL-driven: /admin/haiku/:id opens a copy of that haiku,
  // navigating back to /admin/haiku closes it. An id that isn't in the
  // loaded list (stale link, deleted item) falls back to the list.
  useEffect(() => {
    if (!id) {
      setOpenHaiku(null);
      return;
    }
    if (openHaiku?.id === id || !loaded) return;
    const item = haikuList.find((haiku) => haiku.id === id);
    if (item) {
      setOpenHaiku({ ...item });
    } else {
      navigate(listUrl, { replace: true });
    }
  }, [id, openHaiku, loaded, haikuList, navigate, listUrl]);

  // The open copy is dirty when it differs from its saved list entry;
  // navigating away then requires confirmation.
  const savedHaiku = openHaiku
    ? haikuList.find((haiku) => haiku.id === openHaiku.id)
    : undefined;
  const dirty =
    !!openHaiku && JSON.stringify(openHaiku) !== JSON.stringify(savedHaiku);
  useUnsavedChanges(dirty);
  // ...and the same fact tells the helper what is on her screen, so its
  // answers are about the haiku she is actually looking at. A haiku has no
  // title, so its first written line names it — as it does in the delete
  // confirmation.
  useAssistantSubject(
    openHaiku
      ? {
          what: "haiku",
          id: openHaiku.id,
          title: itemName(...openHaiku.lines),
          dirty,
        }
      : {},
  );

  const deleteHaiku = async (id: string) => {
    await saveList(
      removeItemById(haikuList, id),
      "Haiku deleted",
      LIST_CHANGE_FAILED_MESSAGE,
    );
  };

  // List display functions ---------------------------------------------------

  const onNewItem = () => {
    confirm(
      "This will create a new empty haiku which you can edit. Do you want to continue?",
      () => createNewHaiku(),
    );
  };

  const createNewHaiku = async () => {
    const newHaiku: Haiku = { lines: [], publisher: "", id: uuidv4() };
    const newHaikuList = [...haikuList, { ...newHaiku }];
    if (
      await saveList(
        newHaikuList,
        "New haiku created",
        LIST_CHANGE_FAILED_MESSAGE,
      )
    ) {
      navigate(itemUrl(newHaiku.id));
    }
  };

  const onDelete = (id: string) => {
    // A haiku has no title, so its first written line names it in the
    // confirmation — the same words the row shows.
    const haiku = haikuList.find((item) => item.id === id);
    confirm(
      deleteConfirmationMessage("haiku", ...(haiku?.lines ?? [])),
      () => deleteHaiku(id),
      undefined,
      { destructive: true },
    );
  };

  const onMove = async (id: string, direction: "up" | "down") => {
    const newHaikuList = moveItemByIdByOne(haikuList, id, direction);
    await saveList(newHaikuList, "Order updated", LIST_CHANGE_FAILED_MESSAGE);
  };

  const onEdit = (id: string) => {
    navigate(itemUrl(id));
  };

  // Editor functions ---------------------------------------------------------

  const saveOpenHaiku = async () => {
    if (!openHaiku) return;
    const newHaikuList = haikuList.slice();
    const idx = newHaikuList.findIndex((haiku) => haiku.id === openHaiku.id);
    if (idx === -1) {
      console.error("Haiku not found");
      return;
    }
    newHaikuList[idx] = { ...openHaiku };
    await saveList(newHaikuList, "Haiku saved");
  };

  // An editor must never open over a failed load.
  return openHaiku && !loadFailed ? (
    <HaikuEditor
      haiku={openHaiku}
      setHaiku={setOpenHaiku}
      saveDisabled={
        openHaiku.lines.length === 0 || openHaiku.lines[0].length === 0
      }
      onSave={saveOpenHaiku}
      onClose={() => navigate(listUrl)}
    />
  ) : (
    <ItemList
      loadError={
        loadFailed
          ? { message: "Failed to load haiku.", onRetry: load }
          : undefined
      }
      items={haikuList}
      loaded={loaded}
      // Matches the sidebar link, so the page says which section she is in.
      title="Haiku"
      noun="haiku"
      addLabel="Add a haiku"
      getSearchText={(haiku) => [...haiku.lines, haiku.publisher].join(" ")}
      onNewItem={onNewItem}
      onEdit={onEdit}
      onDelete={onDelete}
      onMove={onMove}
      // The row's own markup rather than the shared HaikuContent: that
      // component is styled by the PUBLIC site's unlayered
      // haiku-content.css, which would beat anything stated here, and it
      // renders the poem over a photograph rather than on the admin's
      // paper. The boards want her lines in the serif she wrote them in,
      // with the publisher quiet underneath (`HaikuList.png`).
      renderItem={(haiku) => (
        <>
          <div className="text-foreground font-serif text-[17px] leading-relaxed">
            {haiku.lines.map((line, index) => (
              <div key={index}>{line}</div>
            ))}
          </div>
          <div className="text-muted-foreground mt-2 font-sans text-sm">
            {haiku.publisher}
          </div>
        </>
      )}
    />
  );
}
