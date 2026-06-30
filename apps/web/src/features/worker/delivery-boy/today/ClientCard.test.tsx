import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ClientCard } from './ClientCard';
import type { TodayClientCard } from './today.types';

const baseCard: TodayClientCard = {
  clientId: 'c1',
  name: 'Hotel Sunshine',
  clientType: 'HOTEL',
  kind: 'PICKUP',
  color: 'Amber',
  address: '12 MG Road, Bengaluru',
  contactPhone: '+91 98765 43210',
  pendingIssues: 0,
};

describe('ClientCard', () => {
  it('renders the client name, humanised type and address', () => {
    render(<ClientCard card={baseCard} />);
    expect(screen.getByText('Hotel Sunshine')).toBeInTheDocument();
    expect(screen.getByText('Hotel')).toBeInTheDocument();
    expect(screen.getByText('12 MG Road, Bengaluru')).toBeInTheDocument();
  });

  it('renders a tap-to-call tel: link and a Google Maps navigation link', () => {
    render(<ClientCard card={baseCard} />);

    const call = screen.getByRole('link', { name: 'Call Hotel Sunshine' });
    expect(call).toHaveAttribute('href', 'tel:+919876543210');

    const navigate = screen.getByRole('link', {
      name: 'Navigate to Hotel Sunshine',
    });
    expect(navigate).toHaveAttribute(
      'href',
      'https://www.google.com/maps/dir/?api=1&destination=12%20MG%20Road%2C%20Bengaluru',
    );
  });

  it('shows a pending-issues badge only when issues are outstanding', () => {
    const { rerender } = render(<ClientCard card={baseCard} />);
    expect(screen.queryByLabelText('pending issues')).not.toBeInTheDocument();

    rerender(<ClientCard card={{ ...baseCard, pendingIssues: 3 }} />);
    expect(screen.getByLabelText('pending issues')).toHaveTextContent(
      '3 pending',
    );
  });

  it('hides the call action and falls back to the name for navigation when no contact details exist', () => {
    render(
      <ClientCard
        card={{ ...baseCard, contactPhone: null, address: null }}
      />,
    );
    expect(
      screen.queryByRole('link', { name: /^Call/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByText('No address on file')).toBeInTheDocument();

    const navigate = screen.getByRole('link', {
      name: 'Navigate to Hotel Sunshine',
    });
    expect(navigate).toHaveAttribute(
      'href',
      'https://www.google.com/maps/dir/?api=1&destination=Hotel%20Sunshine',
    );
  });
});
