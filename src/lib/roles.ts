// Login roles. Plain constants so both server code and client components can use them.
export type Role = "OWNER" | "STAFF" | "VIEWER";
export const ROLE_LABEL: Record<Role, string> = { OWNER: "Admin (owner)", STAFF: "Editor (staff)", VIEWER: "Viewer (view only)" };
export const ROLE_SHORT: Record<Role, string> = { OWNER: "Owner", STAFF: "Staff", VIEWER: "View only" };
/** Message shown when a view-only login tries to change something. */
export const VIEW_ONLY = "View-only access: you can look at everything and download PDFs, but not make changes.";
/** Owner and staff can create, edit and delete; a viewer can't. */
export const canEdit = (role: string | null | undefined) => role === "OWNER" || role === "STAFF";
