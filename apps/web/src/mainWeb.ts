import { waitForNimiShell } from "@nimiplatform/app-shell";
import { installWorkspaceTransport } from "./lib/nimiWebWorkspace";
import { mountNimi } from "./bootstrap/nimi";

installWorkspaceTransport();
void waitForNimiShell().then((shell) => mountNimi(shell, true));
