// First, before anything that could fail to load: the reload a code change asks for.
import "./lib/reloadOnChange.ts";
import { createApp } from "vue";

import App from "./App.vue";
import "./style.css";

createApp(App).mount("#app");
