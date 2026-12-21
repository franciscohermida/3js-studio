// First, before anything that could fail to load: the reload a code change asks for.
import "./lib/reloadOnChange.ts";
import { webgpuSupport } from "@3js-studio/viewport";
import { createApp } from "vue";

import App from "./App.vue";
import "./style.css";

// WebGPU only (@3js-studio/viewport, webgpu.ts): without it the studio says so and what it needs, rather than starting on
// WebGL 2 and failing later, far from the cause.
void webgpuSupport().then((support) => {
  if (support.ok) {
    createApp(App).mount("#app");
    return;
  }
  const root = document.getElementById("app")!;
  root.innerHTML = `
    <main style="max-width: 34rem; margin: 18vh auto 0; padding: 0 1.5rem; font: 15px/1.55 system-ui, sans-serif; color: #e6e1d8">
      <h1 style="font-size: 20px; margin: 0 0 0.75rem">3js Studio needs WebGPU</h1>
      <p style="margin: 0 0 0.75rem"></p>
      <p style="margin: 0; color: #a8a297">It runs in current Chrome or Edge (Windows, macOS, ChromeOS, Android 12 and later), Safari 26 (macOS, iOS, iPadOS) and Firefox 141 or later on Windows (145 on Apple silicon Macs), with hardware acceleration on.</p>
    </main>`;
  root.querySelector("p")!.textContent = support.reason;
  document.body.style.background = "#16151a";
});
