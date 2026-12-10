import { mountShell } from "../shell";
import { RESOURCES } from "../../shared/catalog";
import "../shipped/shipped.css";
import "../siro/siro.css";
import "./start.css";

mountShell("start");

// The tool count comes from the catalog the site is built from; the HTML keeps a static number for no-JS readers.
for (const el of document.querySelectorAll("[data-count]")) el.textContent = String(RESOURCES.length);
