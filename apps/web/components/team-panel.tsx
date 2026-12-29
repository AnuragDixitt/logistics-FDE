"use client";

import { useEffect, useState, type FormEvent } from "react";
import {
  createOrgInvite,
  fetchOrgInvites,
  fetchOrgMembers,
  revokeOrgInvite,
  type OrgInvite,
  type OrgMember
} from "@/app/api";
import { ASSIGNABLE_ROLES, roleLabel, type AuthUser } from "@/app/auth";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import { toast } from "@/components/ui/toast";

function inviteLink(invite: OrgInvite): string {
  if (!invite.acceptPath) return "";
  if (typeof window === "undefined") return invite.acceptPath;
  return `${window.location.origin}${invite.acceptPath}`;
}

function formatExpiry(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export function TeamPanel({ user }: { user: AuthUser }) {
  const roleOptions = ASSIGNABLE_ROLES[user.orgType] ?? [];
  const [members, setMembers] = useState<OrgMember[]>([]);
  const [invites, setInvites] = useState<OrgInvite[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [email, setEmail] = useState("");
  const [role, setRole] = useState(roleOptions[0]?.value ?? "");
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [lastInvite, setLastInvite] = useState<OrgInvite | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [memberList, inviteList] = await Promise.all([fetchOrgMembers(), fetchOrgInvites()]);
        if (!active) return;
        setMembers(memberList);
        setInvites(inviteList);
      } catch (err) {
        if (active) setLoadError(err instanceof Error ? err.message : "Could not load your team.");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  async function handleInvite(event: FormEvent) {
    event.preventDefault();
    setFormError(null);
    setCopied(false);
    const trimmed = email.trim();
    if (!trimmed || !role) {
      setFormError("Enter an email and pick a role.");
      return;
    }
    setCreating(true);
    try {
      const invite = await createOrgInvite(trimmed, role);
      setLastInvite(invite);
      // The list endpoint never returns the token, so show the just-created invite
      // (with its one-time link) at the top until the roster is reloaded.
      setInvites((current) => [invite, ...current.filter((existing) => existing.id !== invite.id)]);
      setEmail("");
      toast.success(`Invite created for ${invite.email}.`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not send the invite.");
    } finally {
      setCreating(false);
    }
  }

  async function handleRevoke(invite: OrgInvite) {
    try {
      await revokeOrgInvite(invite.id);
      setInvites((current) => current.filter((existing) => existing.id !== invite.id));
      if (lastInvite?.id === invite.id) setLastInvite(null);
      toast.success("Invite revoked.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not revoke the invite.");
    }
  }

  async function copyLink(invite: OrgInvite) {
    const link = inviteLink(invite);
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
      toast.error("Couldn't copy — select the link and copy it manually.");
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Invite a teammate</CardTitle>
          <CardDescription>
            Send an invite to add someone to {user.orgName}. They set their own password from
            the link.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <form onSubmit={handleInvite} className="flex flex-wrap items-end gap-2">
            <div className="flex min-w-[180px] flex-1 flex-col gap-1.5">
              <Label htmlFor="invite-email">Work email</Label>
              <Input
                id="invite-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="teammate@company.com"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="invite-role">Role</Label>
              <Select value={role} onValueChange={setRole}>
                <SelectTrigger id="invite-role" className="w-[170px]">
                  <SelectValue placeholder="Select a role" />
                </SelectTrigger>
                <SelectContent>
                  {roleOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button type="submit" disabled={creating}>
              {creating ? "Sending..." : "Send invite"}
            </Button>
          </form>

          {formError && (
            <p className="rounded-md bg-muted px-3 py-2 text-sm text-foreground">{formError}</p>
          )}

          {lastInvite?.acceptPath && (
            <div className="rounded-lg border border-dashed bg-muted/40 p-3">
              <p className="mb-1 text-sm font-medium">Invite created for {lastInvite.email}</p>
              <p className="mb-2 text-xs text-muted-foreground">
                Share this single-use link — it&apos;s shown only once.
              </p>
              <div className="flex items-center gap-2">
                <Input readOnly value={inviteLink(lastInvite)} className="font-mono text-xs" />
                <Button type="button" variant="outline" onClick={() => copyLink(lastInvite)}>
                  {copied ? "Copied" : "Copy"}
                </Button>
              </div>
            </div>
          )}

          <div>
            <p className="mb-2 text-sm font-medium">Pending invites</p>
            {invites.length === 0 ? (
              <p className="text-sm text-muted-foreground">No invites awaiting acceptance.</p>
            ) : (
              <ul className="space-y-2">
                {invites.map((invite) => (
                  <li
                    key={invite.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{invite.email}</p>
                      <p className="text-xs text-muted-foreground">
                        {roleLabel(invite.role)} · invited by {invite.invitedBy} · expires{" "}
                        {formatExpiry(invite.expiresAt)}
                      </p>
                    </div>
                    <Button type="button" variant="outline" size="sm" onClick={() => handleRevoke(invite)}>
                      Revoke
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Team members</CardTitle>
          <CardDescription>Everyone with access to {user.orgName}.</CardDescription>
        </CardHeader>
        <CardContent>
          {loadError && (
            <p className="mb-3 rounded-md bg-muted px-3 py-2 text-sm text-foreground">{loadError}</p>
          )}
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading team…</p>
          ) : members.length === 0 ? (
            <p className="text-sm text-muted-foreground">No members yet.</p>
          ) : (
            <ul className="space-y-2">
              {members.map((member) => (
                <li
                  key={member.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2.5"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">
                      {member.name}
                      {member.isSelf && (
                        <span className="ml-2 text-xs font-normal text-muted-foreground">You</span>
                      )}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">{member.email}</p>
                  </div>
                  <Badge variant="secondary">{roleLabel(member.role)}</Badge>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
