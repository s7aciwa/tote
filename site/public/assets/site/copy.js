// Copy buttons on code snippets: [data-copy-target] names the id of the <code> to copy.
(() => {
  const live = document.getElementById("live-status");
  document.querySelectorAll("[data-copy-target]").forEach((button) => {
    button.addEventListener("click", async () => {
      const targetId = button.getAttribute("data-copy-target");
      if (!targetId) return;
      const codeEl = document.getElementById(targetId);
      if (!codeEl || !navigator.clipboard) return;
      try {
        await navigator.clipboard.writeText(codeEl.textContent || "");
        const prev = button.textContent;
        button.textContent = "Copied";
        if (live) live.textContent = "Command copied to clipboard.";
        window.setTimeout(() => {
          button.textContent = prev || "Copy";
        }, 1600);
      } catch {
        // Clipboard unavailable.
      }
    });
  });
})();
