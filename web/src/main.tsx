import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import { BASE_PATH } from "./lib/router";

const LegacyApp = lazy(() => import("./App").then((m) => ({ default: m.App })));
const NextRoot = lazy(() => import("./Root").then((m) => ({ default: m.Root })));

function isNextPath(pathname: string): boolean {
  return pathname === BASE_PATH || pathname.startsWith(`${BASE_PATH}/`);
}

const useNext = isNextPath(window.location.pathname);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Suspense fallback={null}>{useNext ? <NextRoot /> : <LegacyApp />}</Suspense>
  </StrictMode>,
);
