import { Badge } from '@/components/ui/badge';
import { buttonVariants } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { cn } from '@/lib/cn';
import { buildGoogleMapsNavUrl, buildTelHref } from './maps';
import type { TodayClientCard } from './today.types';

/** Humanise a ClientType enum value for display (e.g. COACHING_CENTER). */
function clientTypeLabel(type: TodayClientCard['clientType']): string {
  return type
    .toLowerCase()
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/**
 * A single client card on the delivery-boy today view (Req 5.3, 8.1). Shows the
 * client name, type and address, a pending-issues warning badge when any are
 * outstanding, and two field actions: tap-to-call (`tel:` link, shown only when
 * a phone is known) and a Google Maps navigation deep link (always available,
 * falling back to the client name when no address is recorded).
 */
export function ClientCard({ card }: { card: TodayClientCard }) {
  const telHref = buildTelHref(card.contactPhone);
  const mapsHref = buildGoogleMapsNavUrl(card.address?.trim() || card.name);
  const hasPendingIssues = (card.pendingIssues ?? 0) > 0;

  return (
    <Card data-testid="client-card" aria-label={`${card.name} ${card.kind}`}>
      <CardHeader>
        <div className="flex items-start justify-between gap-2">
          <CardTitle>{card.name}</CardTitle>
          {hasPendingIssues ? (
            <Badge variant="destructive" aria-label="pending issues">
              {card.pendingIssues} pending
            </Badge>
          ) : null}
        </div>
        <p className="text-sm text-muted-foreground">
          {clientTypeLabel(card.clientType)}
        </p>
      </CardHeader>
      <CardContent>
        <p className="text-sm text-muted-foreground">
          {card.address?.trim() ? card.address : 'No address on file'}
        </p>
      </CardContent>
      <CardFooter>
        {telHref ? (
          <a
            href={telHref}
            className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }))}
            aria-label={`Call ${card.name}`}
            data-testid="client-call"
          >
            Call
          </a>
        ) : null}
        <a
          href={mapsHref}
          target="_blank"
          rel="noopener noreferrer"
          className={cn(buttonVariants({ variant: 'outline', size: 'sm' }))}
          aria-label={`Navigate to ${card.name}`}
          data-testid="client-navigate"
        >
          Navigate
        </a>
      </CardFooter>
    </Card>
  );
}
