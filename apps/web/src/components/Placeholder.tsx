/**
 * Lightweight placeholder for routes whose feature pages are delivered by later
 * milestone tasks. Keeps the role-aware shells navigable end-to-end today.
 */
export function Placeholder({ title }: { title: string }) {
  return (
    <div className="space-y-1">
      <h1 className="text-lg font-semibold">{title}</h1>
      <p className="text-sm text-muted-foreground">
        This area is coming soon.
      </p>
    </div>
  );
}
