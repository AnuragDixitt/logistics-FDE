export type OrgType = "shipper" | "transporter" | "warehouse";

export type AuthUser = {
  id: string;
  name: string;
  email: string;
  role: string;
  orgId: string;
  orgName: string;
  orgType: OrgType;
  permissions: string[];
  toursSeen: string[];
};

export function can(user: AuthUser | null, capability: string) {
  return user?.permissions?.includes(capability) ?? false;
}

// Roles an admin can assign when inviting a teammate, per org type. Mirrors
// ASSIGNABLE_ROLES in services/api/auth.py — keep the two in sync.
export const ASSIGNABLE_ROLES: Record<OrgType, { value: string; label: string }[]> = {
  transporter: [
    { value: "admin", label: "Admin" },
    { value: "finance", label: "Finance" },
    { value: "driver", label: "Driver" }
  ],
  shipper: [
    { value: "admin", label: "Admin" },
    { value: "logistics_manager", label: "Logistics manager" }
  ],
  warehouse: [
    { value: "admin", label: "Admin" },
    { value: "gate_supervisor", label: "Gate supervisor" }
  ]
};

/** Human-friendly label for a stored role slug (e.g. "logistics_manager" -> "Logistics manager"). */
export function roleLabel(role: string): string {
  return role.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

const TOKEN_KEY = "settlefreight.token.v1";
const USER_KEY = "settlefreight.user.v1";

// Fired when the API rejects our token (expired/invalid) so the auth gate can
// drop back to the login screen without each caller having to handle it.
export const UNAUTHORIZED_EVENT = "settlefreight:unauthorized";

function canUseStorage() {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

export function getToken(): string | null {
  if (!canUseStorage()) {
    return null;
  }
  return window.localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string) {
  if (canUseStorage()) {
    window.localStorage.setItem(TOKEN_KEY, token);
  }
}

export function getStoredUser(): AuthUser | null {
  if (!canUseStorage()) {
    return null;
  }
  try {
    const value = window.localStorage.getItem(USER_KEY);
    return value ? (JSON.parse(value) as AuthUser) : null;
  } catch {
    return null;
  }
}

export function setStoredUser(user: AuthUser) {
  if (canUseStorage()) {
    window.localStorage.setItem(USER_KEY, JSON.stringify(user));
  }
}

export function clearAuth() {
  if (canUseStorage()) {
    window.localStorage.removeItem(TOKEN_KEY);
    window.localStorage.removeItem(USER_KEY);
  }
}

export function notifyUnauthorized() {
  clearAuth();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  }
}
