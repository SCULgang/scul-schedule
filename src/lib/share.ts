// Share links: /?window=<id> opens that launch window, once the pilot is signed in. The id waits
// in this tab's sessionStorage, so it survives the trip to scul.org to sign in and back.
const KEY = "schedule-shared-window";
const ID = /^[\da-f-]{36}$/;

/** The link that opens a launch window. */
export const shareLink = (id: string) => `${location.origin}/?${new URLSearchParams({ window: id })}`;

/** Moves a shared launch window's id out of the address, to open once signed in. Run once per page load. */
export function rememberShared() {
  const params = new URLSearchParams(location.search);
  const id = params.get("window");
  if (id === null) return;
  if (ID.test(id)) sessionStorage.setItem(KEY, id);
  params.delete("window");
  const rest = params.toString();
  history.replaceState(null, "", `${location.pathname}${rest ? `?${rest}` : ""}${location.hash}`);
}

/** The shared launch window waiting to be opened, if any. */
export const sharedWindow = () => sessionStorage.getItem(KEY);
export const forgetShared = () => sessionStorage.removeItem(KEY);
