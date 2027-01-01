// The editor itself, loaded once it is known that this is what the page shows (main.ts).
import { createApp } from "vue";

import App from "./App.vue";
import "./style.css";

export const openEditor = (app: HTMLElement): void => void createApp(App).mount(app);
