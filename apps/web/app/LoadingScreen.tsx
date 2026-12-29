type LoadingScreenProps = {
  /** Small uppercase label above the title (e.g. section name). */
  eyebrow: string;
  /** Page title, matches the loaded view's heading for visual continuity. */
  title: string;
  /** Primary line under the spinner. */
  message: string;
  /** Optional muted second line describing what is being fetched. */
  detail?: string;
};

/**
 * Full-view loading state shown while a page's first data load is in flight.
 * Reused by the dashboard and the claim room so the spinner/heading stay
 * consistent across the app.
 */
export default function LoadingScreen({ eyebrow, title, message, detail }: LoadingScreenProps) {
  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{eyebrow}</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">{title}</h1>
      </div>
      <div className="flex min-h-[55vh] flex-col items-center justify-center gap-4 text-center">
        <div
          className="h-10 w-10 animate-spin rounded-full border-2 border-muted border-t-foreground"
          role="status"
          aria-label="Loading"
        />
        <div className="space-y-1">
          <p className="text-base font-medium">{message}</p>
          {detail && <p className="text-sm text-muted-foreground">{detail}</p>}
        </div>
      </div>
    </div>
  );
}
