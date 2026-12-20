const GLASS_SELECTOR = "[data-glass-reactive]";

export function useGlassPointer(root: Document | HTMLElement = document) {
  const precisePointer = window.matchMedia("(hover: hover) and (pointer: fine)");
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  let activeSurface: HTMLElement | null = null;
  let pendingSurface: HTMLElement | null = null;
  let pendingX = 0;
  let pendingY = 0;
  let frame = 0;

  function isWithinRoot(node: EventTarget | null): boolean {
    if (!(node instanceof Node)) {
      return false;
    }
    if (root instanceof Document) {
      return root.contains(node);
    }
    return root === node || root.contains(node);
  }

  function clearActiveSurface() {
    activeSurface?.classList.remove("is-glass-active");
    activeSurface = null;
  }

  function renderPointer() {
    frame = 0;
    const surface = pendingSurface;

    if (!surface || !surface.isConnected) {
      clearActiveSurface();
      return;
    }

    if (activeSurface !== surface) {
      clearActiveSurface();
      activeSurface = surface;
      activeSurface.classList.add("is-glass-active");
    }

    const bounds = surface.getBoundingClientRect();
    if (!bounds.width || !bounds.height) {
      return;
    }

    const x = Math.min(bounds.width, Math.max(0, pendingX - bounds.left));
    const y = Math.min(bounds.height, Math.max(0, pendingY - bounds.top));
    const nx = x / bounds.width;
    const ny = y / bounds.height;

    surface.style.setProperty("--glass-x", `${x.toFixed(1)}px`);
    surface.style.setProperty("--glass-y", `${y.toFixed(1)}px`);
    surface.style.setProperty("--glass-shift-x", `${((nx - 0.5) * 3).toFixed(2)}px`);
    surface.style.setProperty("--glass-shift-y", `${((ny - 0.5) * 2).toFixed(2)}px`);
  }

  function handlePointerMove(event: PointerEvent) {
    if (
      !precisePointer.matches ||
      reducedMotion.matches ||
      document.documentElement.dataset.visualMotion === "reduced" ||
      event.pointerType === "touch"
    ) {
      return;
    }

    const target = event.target instanceof Element ? event.target.closest<HTMLElement>(GLASS_SELECTOR) : null;
    if (!target || !isWithinRoot(target)) {
      pendingSurface = null;
      clearActiveSurface();
      return;
    }

    pendingSurface = target;
    pendingX = event.clientX;
    pendingY = event.clientY;

    if (!frame) {
      frame = window.requestAnimationFrame(renderPointer);
    }
  }

  function handlePointerLeave(event: PointerEvent) {
    if (!event.relatedTarget || !isWithinRoot(event.relatedTarget)) {
      pendingSurface = null;
      clearActiveSurface();
    }
  }

  function handleWindowBlur() {
    pendingSurface = null;
    clearActiveSurface();
  }

  function handleMotionPreferenceChange() {
    if (
      reducedMotion.matches ||
      document.documentElement.dataset.visualMotion === "reduced" ||
      !precisePointer.matches
    ) {
      pendingSurface = null;
      clearActiveSurface();
    }
  }

  root.addEventListener("pointermove", handlePointerMove as EventListener, { passive: true });
  root.addEventListener("pointerout", handlePointerLeave as EventListener, { passive: true });
  window.addEventListener("blur", handleWindowBlur);
  reducedMotion.addEventListener("change", handleMotionPreferenceChange);
  precisePointer.addEventListener("change", handleMotionPreferenceChange);

  return () => {
    root.removeEventListener("pointermove", handlePointerMove as EventListener);
    root.removeEventListener("pointerout", handlePointerLeave as EventListener);
    window.removeEventListener("blur", handleWindowBlur);
    reducedMotion.removeEventListener("change", handleMotionPreferenceChange);
    precisePointer.removeEventListener("change", handleMotionPreferenceChange);
    if (frame) {
      window.cancelAnimationFrame(frame);
    }
    clearActiveSurface();
  };
}
