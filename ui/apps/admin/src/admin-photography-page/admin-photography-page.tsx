import { useEffect, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import { useNavigate, useParams } from "react-router";
import { PhotographyPost } from "@kari/shared/models";
import {
  moveItemByIdByOne,
  removeItemById,
} from "@kari/shared/utils/data-list-helpers";
import { ImageService } from "@kari/shared/services/images";
import { PhotographyService } from "@kari/shared/services/photography";
import { PhotographyPostEditor } from "./components/photography-post-editor/photography-post-editor";
import {
  EditorImage,
  newEditorImage,
} from "./components/photography-post-editor/editor-image";
import { PhotographyPostSummary } from "./components/photography-post-summary/photography-post-summary";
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

const LIST_PATH = "/photography";

/** Copies a post deeply enough that edits to the copy never leak back. */
const copyPost = (post: PhotographyPost): PhotographyPost => ({
  ...post,
  images: post.images.map((image) => ({ ...image })),
});

export function AdminPhotographyPage() {
  const getAccessTokenSilently = useAdminToken();
  const { showLoading, hideLoading, confirm, notify } = useAdminUi();
  const { id } = useParams();
  const navigate = useNavigate();
  const { listUrl, itemUrl } = useListUrls(LIST_PATH);
  const {
    list: postList,
    loaded,
    loadFailed,
    load,
    saveList,
  } = useAdminList<PhotographyPost>({
    noun: "photography posts",
    getList: PhotographyService.getListFromApi,
    updateList: PhotographyService.updateList,
  });
  const [openPost, setOpenPost] = useState<PhotographyPost | null>(null);
  // While a post is open in the editor, its images (plus any pending files)
  // live here as id-keyed entries — the single source of truth for the image
  // list. openPost.images is only the as-opened snapshot; saveOpenPost
  // rebuilds the saved images from these entries.
  const [editorImages, setEditorImages] = useState<Array<EditorImage>>([]);

  // The editor is URL-driven: /admin/photography/:id opens a copy of that
  // post, navigating back to /admin/photography closes it. An id that isn't
  // in the loaded list (stale link, deleted item) falls back to the list.
  useEffect(() => {
    if (!id) {
      setOpenPost(null);
      setEditorImages([]);
      return;
    }
    if (openPost?.id === id || !loaded) return;
    const item = postList.find((post) => post.id === id);
    if (item) {
      const openItem = copyPost(item);
      setEditorImages(
        openItem.images.map((image) =>
          newEditorImage(image.image, image.blurb),
        ),
      );
      setOpenPost(openItem);
    } else {
      navigate(listUrl, { replace: true });
    }
  }, [id, openPost, loaded, postList, navigate, listUrl]);

  // Dirty when the open copy's fields differ from the saved list entry, or
  // the editor's image entries differ from the saved images (reorder,
  // add/remove, blurb edit, or a picked file awaiting upload).
  const savedPost = openPost
    ? postList.find((post) => post.id === openPost.id)
    : undefined;
  const editorImagesDirty =
    !!openPost &&
    (editorImages.some((entry) => entry.file) ||
      JSON.stringify(
        editorImages.map(({ image, blurb }) => ({ image, blurb })),
      ) !== JSON.stringify(savedPost?.images));
  const dirty =
    !!openPost &&
    (editorImagesDirty ||
      JSON.stringify(openPost) !== JSON.stringify(savedPost));
  const navigateWithoutGuard = useUnsavedChanges(dirty);
  // The same fact, told to the helper, so it can answer about the post she
  // actually has open rather than photography in general.
  useAssistantSubject(
    openPost
      ? {
          what: "photography post",
          id: openPost.id,
          title: itemName(openPost.title, openPost.subtitle),
          dirty,
        }
      : {},
  );

  const deletePost = async (id: string) => {
    // The post's image objects are deliberately NOT deleted: they may
    // still be referenced by other content (e.g. as the site background),
    // and if not, the image-cleanup sweep collects them later.
    await saveList(
      removeItemById(postList, id),
      "Photography post deleted",
      LIST_CHANGE_FAILED_MESSAGE,
    );
  };

  // List display functions ---------------------------------------------------

  const onNewItem = () => {
    confirm(
      "This will create a new empty photography post which you can then edit. Do you want to continue?",
      () => createNewPost(),
    );
  };

  const createNewPost = async () => {
    const newPost: PhotographyPost = {
      id: uuidv4(),
      title: "",
      subtitle: "",
      blurb: "",
      images: [],
    };

    showLoading("Creating new photography post...");

    const newPostList = [...postList, copyPost(newPost)];
    if (
      await saveList(
        newPostList,
        "New photography post created",
        LIST_CHANGE_FAILED_MESSAGE,
      )
    ) {
      navigate(itemUrl(newPost.id));
    }
  };

  const onDelete = (id: string) => {
    const post = postList.find((item) => item.id === id);
    confirm(
      deleteConfirmationMessage(
        "photography post",
        post?.title,
        post?.subtitle,
      ),
      () => deletePost(id),
      undefined,
      { destructive: true },
    );
  };

  const onMove = async (id: string, direction: "up" | "down") => {
    const newPostList = moveItemByIdByOne(postList, id, direction);
    await saveList(newPostList, "Order updated", LIST_CHANGE_FAILED_MESSAGE);
  };

  const onEdit = (id: string) => {
    navigate(itemUrl(id));
  };

  // Editor functions ---------------------------------------------------------

  const saveOpenPost = async () => {
    if (!openPost) return;
    const newPostList = postList.slice();
    const idx = newPostList.findIndex((post) => post.id === openPost.id);
    if (idx === -1) {
      console.error("Post not found");
      return;
    }

    const originalPost = copyPost(newPostList[idx]);

    // Upload images in the new post that are not in the original,
    // building fresh image objects instead of mutating the open post's
    // React state in place. The list is only written after the uploads
    // have succeeded, so a failure at any step leaves the published post
    // intact.
    const editedPost = copyPost(openPost);
    try {
      showLoading("Uploading images...");
      editedPost.images = [];
      // Counted up front so the overlay can say "photo 2 of 3" from the
      // first byte. Picking a file clears the row's stored name
      // (photography-post-editor's setImageFile), so a row carrying a file
      // is never "in the original" and this is exactly the set the loop
      // below uploads.
      const uploadCount = editorImages.filter(
        (entry) => entry.file !== null,
      ).length;
      let uploaded = 0;
      for (const entry of editorImages) {
        const newImage = { image: entry.image, blurb: entry.blurb };
        const isInOriginal = originalPost.images.some((img) => {
          return img.image === newImage.image;
        });
        if (!isInOriginal && entry.file) {
          // image was not in original and must be added
          uploaded += 1;
          const fileName = await ImageService.upload(
            entry.file,
            true,
            getAccessTokenSilently,
            reportUploadProgress(showLoading, {
              index: uploaded,
              count: uploadCount,
            }),
          );
          if (!fileName) {
            throw new Error("Failed to upload image");
          }
          newImage.image = fileName;
        }
        editedPost.images.push(newImage);
      }
    } catch (error) {
      console.error(error);
      notify(saveFailureMessage(error), "error");
      hideLoading();
      return;
    }

    // save the post list. Images removed from the post are deliberately
    // NOT deleted from storage: they may still be referenced by other
    // content (e.g. as the site background), and if not, the
    // image-cleanup sweep collects them later.
    newPostList[idx] = editedPost;
    if (!(await saveList(newPostList, "Photography post saved"))) return;
    // The dirty flag still reflects the pre-save state until the next
    // render, so close the editor via the guard bypass.
    navigateWithoutGuard(listUrl);
  };

  const closeOpenPost = () => {
    navigate(listUrl);
  };

  // An editor must never open over a failed load.
  return openPost && !loadFailed ? (
    <PhotographyPostEditor
      post={openPost}
      setPost={setOpenPost}
      saveDisabled={openPost.title.length === 0}
      onSave={saveOpenPost}
      onClose={closeOpenPost}
      images={editorImages}
      setImages={setEditorImages}
    />
  ) : (
    <ItemList
      loadError={
        loadFailed
          ? { message: "Failed to load photography posts.", onRetry: load }
          : undefined
      }
      items={postList}
      loaded={loaded}
      // Matches the sidebar link, so the page says which section she is in.
      title="Photography"
      noun="photography posts"
      addLabel="Add a photography post"
      getSearchText={(post) =>
        [
          post.title,
          post.subtitle,
          post.blurb,
          ...post.images.map((image) => image.blurb),
        ].join(" ")
      }
      onNewItem={onNewItem}
      onEdit={onEdit}
      onDelete={onDelete}
      onMove={onMove}
      renderItem={(post) => (
        <PhotographyPostSummary post={post} onClick={() => onEdit(post.id)} />
      )}
    />
  );
}
