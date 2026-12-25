import { useEffect, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import { useNavigate, useParams } from "react-router";
import { Haiga } from "@kari/shared/models";
import { HaigaService } from "@kari/shared/services/haiga";
import { ImageService } from "@kari/shared/services/images";
import { HaigaEditor } from "./components/haiga-editor/haiga-editor";
import {
  moveItemByIdByOne,
  removeItemById,
} from "@kari/shared/utils/data-list-helpers";
import { apiImageUrl } from "@kari/shared/utils/image-management-helpers";
import { ItemList } from "../components/item-list/item-list";
import { deleteConfirmationMessage } from "../delete-confirmation";
import { itemName } from "../item-name";
import { useAssistantSubject } from "../assistant/use-assistant-subject";
import { useAdminToken } from "../hooks/use-admin-token";
import { useAdminUi } from "../admin-ui-context";
import { useAdminList } from "../use-admin-list";
import {
  LIST_CHANGE_FAILED_MESSAGE,
  saveFailureMessage,
} from "../save-failure";
import { useListUrls } from "../use-list-urls";
import { useUnsavedChanges } from "../use-unsaved-changes";
import { reportUploadProgress } from "../upload-feedback";

const LIST_PATH = "/haiga";

export function AdminHaigaPage() {
  const getAccessTokenSilently = useAdminToken();
  const { showLoading, hideLoading, confirm, notify } = useAdminUi();
  const { id } = useParams();
  const navigate = useNavigate();
  const { listUrl, itemUrl } = useListUrls(LIST_PATH);
  const {
    list: haigaList,
    loaded,
    loadFailed,
    load,
    saveList,
  } = useAdminList<Haiga>({
    noun: "haiga",
    getList: HaigaService.getListFromApi,
    updateList: HaigaService.updateList,
  });
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [openHaiga, setOpenHaiga] = useState<Haiga | null>(null);

  // The editor is URL-driven: /admin/haiga/:id opens a copy of that haiga,
  // navigating back to /admin/haiga closes it. An id that isn't in the
  // loaded list (stale link, deleted item) falls back to the list.
  useEffect(() => {
    if (!id) {
      setOpenHaiga(null);
      setImageFile(null);
      return;
    }
    if (openHaiga?.id === id || !loaded) return;
    const item = haigaList.find((haiga) => haiga.id === id);
    if (item) {
      setOpenHaiga({ ...item });
      setImageFile(null);
    } else {
      navigate(listUrl, { replace: true });
    }
  }, [id, openHaiga, loaded, haigaList, navigate, listUrl]);

  // The open copy is dirty when it differs from its saved list entry or a
  // replacement image has been picked but not saved.
  const savedHaiga = openHaiga
    ? haigaList.find((haiga) => haiga.id === openHaiga.id)
    : undefined;
  const dirty =
    !!openHaiga &&
    (imageFile !== null ||
      JSON.stringify(openHaiga) !== JSON.stringify(savedHaiga));
  useUnsavedChanges(dirty);
  // The same fact, told to the helper: which haiga is open and whether it
  // has been changed since it was saved.
  useAssistantSubject(
    openHaiga
      ? {
          what: "haiga",
          id: openHaiga.id,
          title: itemName(...openHaiga.lines),
          dirty,
        }
      : {},
  );

  const deleteHaiga = async (id: string) => {
    const newDataList = removeItemById(haigaList, id);
    // The image object is deliberately NOT deleted: it may still be
    // referenced by other content (e.g. as the site background), and if
    // not, the image-cleanup sweep collects it later.
    await saveList(newDataList, "Haiga deleted", LIST_CHANGE_FAILED_MESSAGE);
  };

  // List display functions ---------------------------------------------------

  const onNewItem = () => {
    confirm(
      "This will create a new empty haiga that you can edit. Do you want to continue?",
      () => createNewHaiga(),
    );
  };

  const createNewHaiga = async () => {
    const newHaiga: Haiga = {
      lines: [],
      publisher: "",
      id: uuidv4(),
      image: "",
    };
    const newHaigaList = [...haigaList, { ...newHaiga }];
    if (
      await saveList(
        newHaigaList,
        "New haiga created",
        LIST_CHANGE_FAILED_MESSAGE,
      )
    ) {
      navigate(itemUrl(newHaiga.id));
    }
  };

  const onDelete = (id: string) => {
    // The haiku lines of a haiga live inside its artwork, so many carry
    // none here; those fall back to the untitled wording.
    const haiga = haigaList.find((item) => item.id === id);
    confirm(
      deleteConfirmationMessage("haiga", ...(haiga?.lines ?? [])),
      () => deleteHaiga(id),
      undefined,
      { destructive: true },
    );
  };

  const onMove = async (id: string, direction: "up" | "down") => {
    const newHaigaList = moveItemByIdByOne(haigaList, id, direction);
    await saveList(newHaigaList, "Order updated", LIST_CHANGE_FAILED_MESSAGE);
  };

  const onEdit = (id: string) => {
    navigate(itemUrl(id));
  };

  // Editor functions ---------------------------------------------------------

  const uploadImage = async (file: File | null) => {
    showLoading("Uploading image...");
    try {
      return await ImageService.upload(
        file,
        true,
        getAccessTokenSilently,
        reportUploadProgress(showLoading),
      );
    } finally {
      hideLoading();
    }
  };

  const saveOpenHaiga = async () => {
    if (!openHaiga) return;
    let fileName = openHaiga.image;
    if (imageFile) {
      try {
        // Upload the replacement first — the list is only written after
        // the upload has succeeded, so a failure at any step leaves the
        // published haiga intact.
        const newFileName = await uploadImage(imageFile);
        if (!newFileName) {
          throw new Error("Failed to upload image");
        }
        fileName = newFileName;
      } catch (error) {
        console.error(error);
        notify(saveFailureMessage(error), "error");
        return;
      }
    }
    const editedHaiga: Haiga = { ...openHaiga, image: fileName };
    const newDataList = haigaList.slice();
    const idx = newDataList.findIndex((haiga) => haiga.id === openHaiga.id);
    if (idx === -1) {
      console.error("Haiga not found");
      return;
    }
    newDataList[idx] = editedHaiga;
    // The replaced image is deliberately NOT deleted: it may still be
    // referenced by other content (e.g. as the site background), and if
    // not, the image-cleanup sweep collects it later.
    if (await saveList(newDataList, "Haiga saved")) {
      setOpenHaiga(editedHaiga);
      setImageFile(null);
    }
  };

  // An editor must never open over a failed load.
  return openHaiga && !loadFailed ? (
    <HaigaEditor
      haiga={openHaiga}
      setHaiga={setOpenHaiga}
      // The artwork is the content — the haiku lines live inside the image
      // itself, so an image (already saved or freshly picked) is all that's
      // required.
      saveDisabled={openHaiga.image.length === 0 && imageFile === null}
      setImageFile={setImageFile}
      imageFile={imageFile}
      onSave={saveOpenHaiga}
      onClose={() => navigate(listUrl)}
    />
  ) : (
    <ItemList
      loadError={
        loadFailed
          ? { message: "Failed to load haiga.", onRetry: load }
          : undefined
      }
      items={haigaList}
      loaded={loaded}
      // Matches the sidebar link, so the page says which section she is in.
      title="Haiga"
      noun="haiga"
      addLabel="Add a haiga"
      getSearchText={(haiga) => [...haiga.lines, haiga.publisher].join(" ")}
      onNewItem={onNewItem}
      onEdit={onEdit}
      onDelete={onDelete}
      onMove={onMove}
      // The row's own markup rather than the shared HaigaContent: that
      // component is styled by the PUBLIC site's unlayered
      // haiga-content.css, which would beat anything stated here.
      // The boards (`HaigaList.png`, `HaigaListMobile.png`) want the
      // artwork's small square thumbnail with the publisher quietly beside
      // it, at every width.
      renderItem={(haiga) => (
        <div className="flex flex-row items-center gap-4">
          <img
            src={apiImageUrl(haiga.image, "thumb")}
            // The haiku lines are part of the artwork itself and are never
            // rendered as text here, so they only describe the picture —
            // and most haiga carry none, hence the plain fallback.
            alt={haiga.lines.join(", ") || "haiga"}
            className="size-20 shrink-0 rounded-lg object-cover"
            loading="lazy"
            decoding="async"
          />
          <div className="text-muted-foreground min-w-0 font-sans text-sm">
            {haiga.publisher}
          </div>
        </div>
      )}
    />
  );
}
