import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import { useNavigate, useParams } from "react-router";
import { BlogPost } from "@kari/shared/models";
import {
  moveItemByIdByOne,
  removeItemById,
} from "@kari/shared/utils/data-list-helpers";
import {
  formatPostDate,
  todayAsPostDate,
} from "@kari/shared/utils/date-helpers";
import { BlogService } from "@kari/shared/services/blog";
import { ImageService } from "@kari/shared/services/images";
import { lazyWithRetry } from "@kari/shared/components/error-boundary/lazy-with-retry";
import { LoadingLine } from "../components/loading-line/loading-line";
import { BlogPostRow } from "./components/blog-post-row/blog-post-row";
import { ItemList } from "../components/item-list/item-list";
import { deleteConfirmationMessage } from "../delete-confirmation";
import { itemName } from "../item-name";
import { useAssistantSubject } from "../assistant/use-assistant-subject";
import { useAdminToken } from "../hooks/use-admin-token";
import { useAdminUi } from "../admin-ui-context";
import { useAdminList } from "../use-admin-list";
import {
  CREATE_INCOMPLETE_MESSAGE,
  LIST_CHANGE_FAILED_MESSAGE,
} from "../save-failure";
import { useListUrls } from "../use-list-urls";
import { useUnsavedChanges } from "../use-unsaved-changes";
import { saveBlogPost } from "./blog-post-save";

const LIST_PATH = "/other-works";

// The one lazy boundary in the admin app (#419). The editor is the only
// thing in the tree that touches tiptap/prosemirror, and that stack is
// about half of the admin bundle; loading it statically made every admin
// page — this page's own list included — pay for it. Everything else here
// stays statically imported, per the note in app.tsx.
//
// The chunk is named `blog-post-editor` and budgeted in
// apps/admin/vite.config.ts, so a static import creeping back in fails the
// build by name rather than silently re-inflating `index`.
const BlogPostEditor = lazyWithRetry(() =>
  import("./components/blog-post-editor/blog-post-editor").then((m) => ({
    default: m.BlogPostEditor,
  })),
);

export function AdminOtherWorksPage() {
  const getAccessTokenSilently = useAdminToken();
  const { showLoading, hideLoading, confirm, notify } = useAdminUi();
  const { id } = useParams();
  const navigate = useNavigate();
  const { listUrl, itemUrl } = useListUrls(LIST_PATH);
  const {
    list: postList,
    setList: setPostList,
    loaded,
    loadFailed,
    load,
    saveList: savePostList,
  } = useAdminList<BlogPost>({
    noun: "other works",
    getList: BlogService.getListFromApi,
    updateList: BlogService.updateList,
  });
  const [openPost, setOpenPost] = useState<BlogPost | null>(null);
  const [openPostContent, setOpenPostContent] = useState<string | null>(null);
  const [originalOpenPostContent, setOriginalOpenPostContent] = useState<
    string | null
  >(null);
  // Freshly picked files awaiting upload, keyed by the stable client-side
  // id the editor stamps on the img's title attribute at pick time. The
  // images themselves live inside the Tiptap HTML content, so this
  // id-keyed map — not a parallel index-aligned array — is what ties each
  // pending file to its img node: moving an image around in the content
  // moves its id with it, and the file follows (#134). Entries are only
  // cleared once a save fully succeeds, so a failed save can be retried
  // with every pending file still attached.
  const [pendingImageFiles, setPendingImageFiles] = useState<Map<string, File>>(
    new Map(),
  );
  // The id whose content fetch is in flight, so the URL-sync effect below
  // doesn't kick off a second fetch while one is pending.
  const loadingIdRef = useRef<string | null>(null);

  // Memoised so the URL-sync effect below can list it honestly: beyond
  // `navigate` and `listUrl` (already that effect's deps), it reads only the
  // token getter (stable by `useAdminToken`'s contract, #876), the
  // `useAdminUi` callbacks and state setters, none of which change (#1067).
  const openPostFromList = useCallback(
    async (item: BlogPost) => {
      showLoading("Loading content...");
      try {
        const content = await BlogService.getContent(
          item.id,
          getAccessTokenSilently,
        );
        setPendingImageFiles(new Map());
        setOriginalOpenPostContent(content);
        setOpenPostContent(content);
        setOpenPost({ ...item });
      } catch (error) {
        // Never open the editor with missing content — saving it would
        // overwrite the real content.
        console.error(error);
        notify("Failed to load content", "error");
        navigate(listUrl, { replace: true });
      } finally {
        hideLoading();
      }
    },
    [
      getAccessTokenSilently,
      showLoading,
      hideLoading,
      notify,
      navigate,
      listUrl,
    ],
  );

  // The editor is URL-driven: /admin/other-works/:id fetches that post's
  // content and opens a copy, navigating back to /admin/other-works closes
  // it. An id that isn't in the loaded list (stale link, deleted item)
  // falls back to the list.
  useEffect(() => {
    if (!id) {
      loadingIdRef.current = null;
      setOpenPost(null);
      setOpenPostContent(null);
      setOriginalOpenPostContent(null);
      setPendingImageFiles(new Map());
      return;
    }
    if (openPost?.id === id || !loaded || loadingIdRef.current === id) return;
    const item = postList.find((post) => post.id === id);
    if (!item) {
      navigate(listUrl, { replace: true });
      return;
    }
    loadingIdRef.current = id;
    openPostFromList(item).finally(() => {
      loadingIdRef.current = null;
    });
  }, [id, openPost, loaded, postList, navigate, listUrl, openPostFromList]);

  // Dirty when the open copy's fields, its content, or its pending image
  // files differ from what is saved.
  const savedPost = openPost
    ? postList.find((post) => post.id === openPost.id)
    : undefined;
  const dirty =
    !!openPost &&
    (pendingImageFiles.size > 0 ||
      openPostContent !== originalOpenPostContent ||
      JSON.stringify(openPost) !== JSON.stringify(savedPost));
  const navigateWithoutGuard = useUnsavedChanges(dirty);
  // The same fact, told to the helper, so it knows which piece is open.
  useAssistantSubject(
    openPost
      ? {
          what: "other works item",
          id: openPost.id,
          title: itemName(openPost.title),
          dirty,
        }
      : {},
  );

  const deletePost = async (id: string) => {
    if (!postList.some((post) => post.id === id)) {
      console.error("Post not found");
      return;
    }
    // Save the shortened list first — if this fails the item stays fully
    // intact and referenced.
    const newList = removeItemById(postList, id);
    if (
      !(await savePostList(
        newList,
        "Other works item deleted",
        LIST_CHANGE_FAILED_MESSAGE,
      ))
    )
      return;

    // The saved list no longer references the item, so its content
    // document can go; a failed delete just leaves an orphan. The item's
    // image objects are deliberately NOT deleted: they may still be
    // referenced by other content (e.g. as the site background), and if
    // not, the image-cleanup sweep collects them later.
    showLoading("Deleting other works item content...");
    await BlogService.deleteContent(id, getAccessTokenSilently).catch(
      console.error,
    );
    hideLoading();
  };

  // List display functions ---------------------------------------------------

  const onNewItem = () => {
    confirm(
      "This will create a new empty other works item which you can then edit. Do you want to continue?",
      () => createNewPost(),
    );
  };

  const createNewPost = async () => {
    const id = uuidv4();
    const newPost: BlogPost = {
      id,
      title: "",
      date: todayAsPostDate(),
      isPublished: false,
    };
    const newPostList = [...postList, { ...newPost }];
    if (
      !(await savePostList(newPostList, undefined, LIST_CHANGE_FAILED_MESSAGE))
    )
      return;
    showLoading("Creating new other works item...");
    try {
      await BlogService.updateContent(id, "", false, getAccessTokenSilently);
    } catch (error) {
      console.error(error);
      notify(CREATE_INCOMPLETE_MESSAGE, "error");
      return;
    } finally {
      hideLoading();
    }
    notify("New other works item created");
    navigate(itemUrl(newPost.id));
  };

  const onDelete = (id: string) => {
    const post = postList.find((item) => item.id === id);
    confirm(
      deleteConfirmationMessage("other works item", post?.title),
      () => deletePost(id),
      undefined,
      { destructive: true },
    );
  };

  const onMove = async (id: string, direction: "up" | "down") => {
    const newPostList = moveItemByIdByOne(postList, id, direction);
    await savePostList(
      newPostList,
      "Order updated",
      LIST_CHANGE_FAILED_MESSAGE,
    );
  };

  const onEdit = (id: string) => {
    navigate(itemUrl(id));
  };

  // Editor functions ---------------------------------------------------------

  const onAddImage = (file: File, id: string) => {
    setPendingImageFiles((prev) => new Map(prev).set(id, file));
  };

  // The save itself — image diffing, uploads, and the publish/unpublish/
  // no-flip transaction with its rollbacks — lives in blog-post-save.ts;
  // this wrapper only wires the page's state and services into it and
  // closes the editor when the save fully succeeds.
  const saveOpenPost = async () => {
    if (!openPost) return;
    const originalPostList = postList;
    const newPostList = postList.slice();
    const idx = newPostList.findIndex((post) => post.id === openPost.id);
    if (idx === -1) {
      console.error("Post not found");
      return;
    }
    const originalPost = { ...newPostList[idx] };
    newPostList[idx] = { ...openPost };

    try {
      const result = await saveBlogPost({
        post: openPost,
        wasPublished: originalPost.isPublished,
        newPostList,
        originalContent: originalOpenPostContent,
        newContent: openPostContent,
        pendingImageFiles,
        deps: {
          getToken: getAccessTokenSilently,
          updateContent: BlogService.updateContent,
          uploadImage: ImageService.upload,
          setImagePublished: ImageService.setPublished,
          saveList: savePostList,
          restoreList: async () => {
            await BlogService.updateList(
              originalPostList,
              getAccessTokenSilently,
            );
            setPostList(originalPostList);
          },
          showLoading,
          notify,
        },
      });
      if (result.outcome === "saved") {
        // The dirty flag still reflects the pre-save state until the next
        // render, so close the editor via the guard bypass.
        navigateWithoutGuard(listUrl);
      }
    } finally {
      hideLoading();
    }
  };

  const closeOpenPost = () => {
    navigate(listUrl);
  };

  const openPostIsValid = () => {
    if (!openPost) return false;
    return openPost.title.length > 0;
  };

  // An editor must never open over a failed load.
  return openPost && !loadFailed ? (
    // Local boundary: the page frame and admin menu stay put while the
    // editor's chunk arrives. The same `LoadingLine` the whats-on-test
    // route and the staging route use.
    <Suspense fallback={<LoadingLine />}>
      <BlogPostEditor
        post={openPost}
        content={openPostContent}
        setContent={setOpenPostContent}
        setPost={setOpenPost}
        saveDisabled={!openPostIsValid()}
        onSave={saveOpenPost}
        onClose={closeOpenPost}
        onAddImage={onAddImage}
      />
    </Suspense>
  ) : (
    <ItemList
      loadError={
        loadFailed
          ? { message: "Failed to load other works.", onRetry: load }
          : undefined
      }
      items={postList}
      loaded={loaded}
      // Matches the sidebar link, so the page says which section she is in.
      title="Other works"
      noun="other works"
      addLabel="Add a post"
      getSearchText={(post) =>
        // Both the stored ISO date and the localized form the list shows.
        `${post.title} ${post.date} ${formatPostDate(post.date)}`
      }
      onNewItem={onNewItem}
      onEdit={onEdit}
      onDelete={onDelete}
      onMove={onMove}
      renderItem={(post) => (
        <BlogPostRow post={post} onClick={() => onEdit(post.id)} />
      )}
    />
  );
}
