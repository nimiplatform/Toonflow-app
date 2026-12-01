import { installWorkspaceTransport } from "./lib/nimiWebWorkspace";
import { createWebNimiAppSession, type NimiRemoteAppConfig } from "@nimiplatform/kit/auth/app/web";
import { mountNimi } from "./bootstrap/nimi";

declare const __NIMI_APP_WEB_CONFIG__: NimiRemoteAppConfig;
const session = createWebNimiAppSession(__NIMI_APP_WEB_CONFIG__);
installWorkspaceTransport(session);
mountNimi(session);
