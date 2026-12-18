import { useEffect } from "react";

export const APP_NAME = "Credential expiry monitor";

export function useDocumentTitle(screen: string): void {
  useEffect(() => {
    document.title = `${screen} · ${APP_NAME}`;
  }, [screen]);
}
