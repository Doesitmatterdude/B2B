import { dayRouteSchema, toKolkataWallClock, type DayRoute } from '@bls/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api-client';
import { toTodayClientCard, type TodayRoute } from './today.types';

/** Today's civil date (`YYYY-MM-DD`) in the Asia/Kolkata display timezone. */
export function kolkataToday(now: Date = new Date()): string {
  const w = toKolkataWallClock(now);
  const mm = String(w.month).padStart(2, '0');
  const dd = String(w.day).padStart(2, '0');
  return `${w.year}-${mm}-${dd}`;
}

/**
 * Split a validated daily route into the today view's pickup and delivery
 * worklists (Req 5.3). Kept separate from the query hook so it can be reused
 * and tested without a live fetch.
 */
export function buildTodayRoute(route: DayRoute): TodayRoute {
  const cards = route.entries.map((entry) => toTodayClientCard(entry));
  return {
    date: route.date,
    isHoliday: route.isHoliday,
    pickups: cards.filter((c) => c.kind === 'PICKUP'),
    deliveries: cards.filter((c) => c.kind === 'DELIVERY'),
  };
}

/**
 * Fetch the delivery-boy's route for a date (defaults to today in Asia/Kolkata)
 * via TanStack Query and shape it into pickup/delivery worklists. The response
 * is validated with the shared `dayRouteSchema` so the API and web app never
 * drift on the wire shape.
 */
export function useTodayRoute(date: string = kolkataToday()) {
  return useQuery({
    queryKey: ['today-route', date],
    queryFn: async (): Promise<TodayRoute> => {
      const raw = await api.get<unknown>(
        `/schedules/day?date=${encodeURIComponent(date)}`,
      );
      return buildTodayRoute(dayRouteSchema.parse(raw));
    },
  });
}
