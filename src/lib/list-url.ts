// Remembers the last Credentials list URL (filters, sort, page) so the detail breadcrumb returns to it (spec 5.2).
const KEY = "cem.list-url";

export function rememberListUrl(url: string): void {
  try {
    sessionStorage.setItem(KEY, url);
  } catch {
    // Storage can be unavailable (private mode); the breadcrumb then goes to "/".
  }
}

export function lastListUrl(): string {
  try {
    return sessionStorage.getItem(KEY) ?? "/credentials";
  } catch {
    return "/credentials";
  }
}
