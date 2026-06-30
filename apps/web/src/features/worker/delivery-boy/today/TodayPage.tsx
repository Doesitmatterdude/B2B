import { ClientCard } from './ClientCard';
import type { TodayClientCard } from './today.types';
import { useTodayRoute } from './use-today';

function Section({
  title,
  cards,
  emptyLabel,
}: {
  title: string;
  cards: TodayClientCard[];
  emptyLabel: string;
}) {
  return (
    <section className="space-y-3" data-testid={`today-section-${title.toLowerCase().replace(/\s+/g, '-')}`}>
      <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
        <span className="ml-2 text-foreground">({cards.length})</span>
      </h2>
      {cards.length === 0 ? (
        <p className="text-sm text-muted-foreground">{emptyLabel}</p>
      ) : (
        <div className="space-y-3">
          {cards.map((card) => (
            <ClientCard key={`${card.kind}-${card.clientId}`} card={card} />
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * Delivery-boy "Today" route (Req 5.3, 8.1): renders Today Pickups and Today
 * Deliveries as client cards fetched from the daily-route endpoint via TanStack
 * Query. Each card supports tap-to-call and Google Maps navigation.
 */
export function TodayPage() {
  const { data, isLoading, isError, error, refetch } = useTodayRoute();

  if (isLoading) {
    return <p className="p-4 text-sm text-muted-foreground">Loading today’s route…</p>;
  }

  if (isError) {
    return (
      <div className="space-y-3 p-4">
        <p className="text-sm text-destructive">
          Could not load today’s route
          {error instanceof Error ? `: ${error.message}` : '.'}
        </p>
        <button
          type="button"
          className="text-sm font-medium text-primary underline"
          onClick={() => void refetch()}
        >
          Retry
        </button>
      </div>
    );
  }

  if (data?.isHoliday) {
    return (
      <p className="p-4 text-sm text-muted-foreground">
        Today is a holiday — no pickups or deliveries are scheduled.
      </p>
    );
  }

  return (
    <div className="space-y-6 p-4" data-testid="today-page">
      <Section
        title="Today Pickups"
        cards={data?.pickups ?? []}
        emptyLabel="No pickups scheduled for today."
      />
      <Section
        title="Today Deliveries"
        cards={data?.deliveries ?? []}
        emptyLabel="No deliveries scheduled for today."
      />
    </div>
  );
}
