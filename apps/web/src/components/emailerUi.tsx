import { AlertCircle, Loader2 } from 'lucide-react';

/** Shared look for the AI Emailer's views (EmailerPanel and its children). */

export const card = 'rounded-xl border border-border bg-surface';
export const btn = 'inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold transition-all disabled:opacity-50';
export const btnPrimary = `${btn} bg-module text-onScrim`;
export const btnGhost = `${btn} text-textSecondary hover:bg-surfaceAlt border border-border`;
export const input = 'w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm focus:border-module/50 focus:outline-none';

export function ErrorLine({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <div className="flex items-start gap-2 rounded-xl border border-danger/30 bg-danger/5 px-4 py-3 text-sm text-danger">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> <span>{error}</span>
    </div>
  );
}

export function Spinner() {
  return <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-textSecondary" /></div>;
}
