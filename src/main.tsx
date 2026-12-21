import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ReminderHudApp } from "./components/reminder/ReminderHudApp";
import { ReminderPetApp } from "./components/reminder/ReminderPetApp";
import "./styles.css";

const windowKind = new URLSearchParams(window.location.search).get("window");

if (windowKind === "reminder-hud" || windowKind === "reminder-pet") {
  document.documentElement.classList.add("reminder-hud-window");
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {windowKind === "reminder-pet" ? (
      <ReminderPetApp />
    ) : windowKind === "reminder-hud" ? (
      <ReminderHudApp />
    ) : (
      <App />
    )}
  </React.StrictMode>,
);
