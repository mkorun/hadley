// Editor reloads wait for an open field to close or save (features/updating.ts).
let navigate = () => location.reload()

/** A tab that dismissed Vite's reload needs a new connection. Firefox can ignore a second reload after dismissal. */
export function reconnect(): void {
  navigate = () => location.replace(location.origin + location.pathname + location.search)
  reload()
}

/** Reloads the page, unless a listener of `hadley:reload` holds it. */
export function reload(): void {
  if (document.dispatchEvent(new CustomEvent('hadley:reload', { cancelable: true }))) navigate()
}
