import { useCallback, useEffect, useState } from "react";
import { useAdminToken } from "./hooks/use-admin-token";
import { TokenGetter } from "@kari/shared/services/http";
import { useAdminUi } from "./admin-ui-context";
import { SAVE_FAILED_MESSAGE } from "./save-failure";

export interface UseAdminListOptions<T> {
  /** Plural noun used in overlay messages, e.g. "haiku" or "other works". */
  noun: string;
  getList: (getToken: TokenGetter) => Promise<Array<T>>;
  updateList: (list: Array<T>, getToken: TokenGetter) => Promise<void>;
}

export interface AdminList<T> {
  list: Array<T>;
  /**
   * Replaces the local list without persisting — for rollback paths that
   * have already talked to the API themselves.
   */
  setList: (list: Array<T>) => void;
  /**
   * True once the latest load has succeeded — false before it settles,
   * after it fails, and again while a retry is in flight, since the list
   * is `[]` then only because nothing has arrived. Lets URL-driven pages
   * hold off judging an editor id, and the list hold off calling the
   * section empty (#1278), until the list is real: a failed load must not
   * rule a deep link's id stale, or a successful Retry lands on the list
   * instead of the item she opened (#1296).
   */
  loaded: boolean;
  loadFailed: boolean;
  load: () => Promise<void>;
  /**
   * Persists newList and, on success, makes it the local list. Toasts on
   * error always; toasts success only when a message is given, so
   * multi-step flows can notify once at the end. The error toast defaults
   * to the editor wording ("your changes are still here"); one-click list
   * actions with no form behind them pass `LIST_CHANGE_FAILED_MESSAGE`.
   */
  saveList: (
    newList: Array<T>,
    successMessage?: string,
    failureMessage?: string,
  ) => Promise<boolean>;
}

/**
 * The load/save skeleton shared by the admin list pages: list state, a
 * mount-time load with a retryable failure flag, and a save with the
 * standard toast semantics.
 */
export function useAdminList<T extends { id: string }>({
  noun,
  getList,
  updateList,
}: UseAdminListOptions<T>): AdminList<T> {
  const getAccessTokenSilently = useAdminToken();
  const { showLoading, hideLoading, notify } = useAdminUi();
  const [list, setList] = useState<Array<T>>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  const load = useCallback(async () => {
    showLoading(`Loading ${noun}...`);
    // Reset together: a retry clears the failure, which brings the list
    // page back, and that page must not take the empty list for a loaded
    // one while the retry is in flight.
    setLoaded(false);
    setLoadFailed(false);
    try {
      const data = await getList(getAccessTokenSilently);
      setList(data);
      setLoaded(true);
    } catch (error) {
      // Never show an empty editable list after a failed load — saving it
      // would overwrite the real data.
      console.error(error);
      setLoadFailed(true);
    } finally {
      hideLoading();
    }
  }, [noun, getList, getAccessTokenSilently, showLoading, hideLoading]);

  // `noun` and `getList` are a literal and a static service method at every
  // caller; the rest is identity-stable for the page's life — the token
  // getter by `useAdminToken`'s contract (#876), the `useAdminUi`
  // callbacks by the provider's `useCallback([])`s — so this runs once, on
  // mount (#1067). Keep it that way rather than suppressing the lint rule.
  useEffect(() => {
    load();
  }, [load]);

  const saveList = async (
    newList: Array<T>,
    successMessage?: string,
    failureMessage: string = SAVE_FAILED_MESSAGE,
  ): Promise<boolean> => {
    showLoading(`Updating ${noun}...`);
    try {
      await updateList(newList, getAccessTokenSilently);
      setList(newList);
      if (successMessage) {
        notify(successMessage);
      }
      return true;
    } catch (error) {
      console.error(error);
      notify(failureMessage, "error");
      return false;
    } finally {
      hideLoading();
    }
  };

  return { list, setList, loaded, loadFailed, load, saveList };
}
