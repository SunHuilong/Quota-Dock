import { createApp } from "vue";
import { initializeTheme } from "../shared/theme";
import "../styles/floating-entry.css";

initializeTheme();

async function mountApp() {
  if (import.meta.env.DEV) {
    const params = new URLSearchParams(window.location.search);
    const scenario = params.get("visual-fixture");
    if (scenario !== null) {
      const { installVisualFixture } = await import("../shared/visual-fixture");
      installVisualFixture(scenario);

      const visualDensity = params.get("visual-density");
      if (
        (visualDensity === "expanded" || visualDensity === "compact") &&
        window.floatingBridge
      ) {
        window.floatingBridge.updateFloatingPrefs({ density: visualDensity });
      }
    }
  }

  const { default: FloatingApp } = await import("./FloatingApp.vue");
  createApp(FloatingApp).mount("#floating-app");
}

void mountApp();
