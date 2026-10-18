import { Copy, KeyRound, Plus, RotateCcw } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import notify from "@/lib/notify";
import { trpc } from "@/lib/trpc";

type Props = { onOpenInstructions: () => void };

export function ConnectedAssistantsCard({ onOpenInstructions }: Props) {
  const utils = trpc.useUtils();
  const { data: tokens } = trpc.threads.tokens.list.useQuery();
  const { data: mcpConnections } = trpc.threads.mcp.list.useQuery();
  const [label, setLabel] = useState("");
  const [newToken, setNewToken] = useState<string | null>(null);
  const create = trpc.threads.tokens.create.useMutation({
    onSuccess: async (result) => {
      setNewToken(result.token);
      setLabel("");
      await utils.threads.tokens.list.invalidate();
    },
    onError: (error) => notify.error(error.message || "Couldn’t create the assistant token."),
  });
  const revoke = trpc.threads.tokens.revoke.useMutation({
    onSuccess: async () => {
      await utils.threads.tokens.list.invalidate();
      notify.saved("Assistant token revoked.");
    },
    onError: () => notify.error("Couldn’t revoke that token."),
  });
  const revokeMcp = trpc.threads.mcp.revoke.useMutation({
    onSuccess: async () => {
      await utils.threads.mcp.list.invalidate();
      notify.saved("MCP assistant revoked.");
    },
    onError: () => notify.error("Couldn’t revoke that MCP assistant."),
  });

  const copyToken = async () => {
    if (!newToken) return;
    try {
      await navigator.clipboard.writeText(newToken);
      notify.saved("Token copied. It will not be shown again.");
    } catch {
      notify.error("Couldn’t copy the token. Copy it manually before leaving this page.");
    }
  };

  return (
    <section className="rounded-xl border border-border bg-muted/20 p-4 space-y-3" aria-label="Connected assistants">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4" style={{ color: "var(--accent-tint-text)" }} />
            <p className="text-sm font-semibold text-foreground">Connected assistants</p>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">Give an assistant you trust its own revocable token to read and update your Resume Point.</p>
        </div>
        <button onClick={onOpenInstructions} className="shrink-0 text-xs font-medium underline underline-offset-2" style={{ color: "var(--accent-tint-text)" }}>Instructions</button>
      </div>

      {newToken && (
        <div className="rounded-lg border px-3 py-3" style={{ borderColor: "color-mix(in srgb, var(--amber) 35%, var(--border))", background: "color-mix(in srgb, var(--amber) 8%, var(--card))" }}>
          <p className="text-xs font-semibold text-foreground">Copy this token now. It is shown once.</p>
          <code className="mt-2 block break-all rounded bg-background/70 p-2 text-[11px] text-foreground">{newToken}</code>
          <Button size="sm" variant="outline" className="mt-2 h-8 text-xs" onClick={copyToken}><Copy className="mr-1.5 h-3.5 w-3.5" />Copy token</Button>
        </div>
      )}

      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          maxLength={80}
          placeholder="Assistant name (for example, Claude)"
          className="h-9 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
        />
        <Button size="sm" className="h-9" disabled={!label.trim() || create.isPending} onClick={() => create.mutate({ label: label.trim() })}>
          <Plus className="mr-1.5 h-3.5 w-3.5" />{create.isPending ? "Creating…" : "Create token"}
        </Button>
      </div>

      {(tokens?.length ?? 0) > 0 && (
        <div className="divide-y divide-border rounded-lg border border-border">
          {tokens?.map((token) => (
            <div key={token.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-xs font-medium text-foreground">{token.label}</p>
                <p className="text-[11px] text-muted-foreground">{token.revokedAt ? "Revoked" : token.lastUsedAt ? `Used ${new Date(token.lastUsedAt).toLocaleDateString()}` : "Not used yet"}</p>
              </div>
              {!token.revokedAt && <button onClick={() => revoke.mutate({ id: token.id })} disabled={revoke.isPending} className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-destructive disabled:opacity-50"><RotateCcw className="h-3.5 w-3.5" />Revoke</button>}
            </div>
          ))}
        </div>
      )}

      <div className="space-y-2 border-t border-border pt-3">
        <div>
          <p className="text-xs font-semibold text-foreground">Connected via MCP</p>
          <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">Assistants connected through the one-click Resume Point connector. Revoking one signs it out immediately.</p>
        </div>
        {(mcpConnections?.length ?? 0) === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-3 py-2 text-[11px] text-muted-foreground">No MCP assistants are connected yet.</p>
        ) : (
          <div className="divide-y divide-border rounded-lg border border-border">
            {mcpConnections?.map((connection) => (
              <div key={connection.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium text-foreground">{connection.clientName}</p>
                  <p className="text-[11px] text-muted-foreground">{connection.revokedAt ? "Revoked" : connection.lastUsedAt ? `Used ${new Date(connection.lastUsedAt).toLocaleDateString()}` : `Connected ${new Date(connection.createdAt).toLocaleDateString()}`}</p>
                </div>
                {!connection.revokedAt && <button onClick={() => revokeMcp.mutate({ clientId: connection.clientId })} disabled={revokeMcp.isPending} className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-destructive disabled:opacity-50"><RotateCcw className="h-3.5 w-3.5" />Revoke</button>}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
