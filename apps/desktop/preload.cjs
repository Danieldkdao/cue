const { ipcRenderer } = require("electron");

document.addEventListener(
  "click",
  (event) => {
    if (!event.isTrusted || event.button !== 0 || event.defaultPrevented)
      return;

    const link =
      event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!link) return;

    const url = new URL(link.href);
    if (url.origin === location.origin) return;
    if (url.protocol !== "https:" && url.protocol !== "http:") return;

    event.preventDefault();
    event.stopPropagation();
    ipcRenderer.send("cue:open-external-link", url.href);
  },
  true,
);
