import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Stage1Result } from '@bls/shared';
import { PickupCountFlow } from './PickupCountFlow';
import type { PickupCaptured } from './pickup-submit';

const columns = [
  { itemTypeId: '11111111-1111-4111-8111-111111111111', label: 'Bedsheet' },
  { itemTypeId: '22222222-2222-4222-8222-222222222222', label: 'Towel' },
];
const CLIENT_ID = '33333333-3333-4333-8333-333333333333';

function renderWithClient(ui: ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>,
  );
}

/** Stub the canvas + geolocation so a signature can be captured in jsdom. */
function stubCanvasAndGeo() {
  const ctx = {
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    clearRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
    'data:image/png;base64,AAAA',
  );
  Object.defineProperty(globalThis.navigator, 'geolocation', {
    configurable: true,
    value: {
      getCurrentPosition: (ok: PositionCallback) =>
        ok({
          coords: { latitude: 12.97, longitude: 77.59 },
        } as GeolocationPosition),
    },
  });
}

describe('PickupCountFlow', () => {
  beforeEach(() => {
    stubCanvasAndGeo();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders one count input per configured Item_Column and a live grand total (Req 8.1, 8.2)', () => {
    renderWithClient(
      <PickupCountFlow clientId={CLIENT_ID} itemColumns={columns} onSubmitPickup={vi.fn()} />,
    );
    const inputs = screen.getAllByRole('spinbutton');
    expect(inputs).toHaveLength(2);
    expect(screen.getByTestId('grand-total')).toHaveTextContent('0');

    fireEvent.change(inputs[0], { target: { value: '7' } });
    fireEvent.change(inputs[1], { target: { value: '3' } });
    expect(screen.getByTestId('grand-total')).toHaveTextContent('10');
  });

  it('blocks submission until a client signature is captured (Req 8.4)', async () => {
    const onSubmitPickup = vi.fn();
    renderWithClient(
      <PickupCountFlow clientId={CLIENT_ID} itemColumns={columns} onSubmitPickup={onSubmitPickup} />,
    );

    fireEvent.click(screen.getByRole('button', { name: /submit pickup/i }));

    expect(
      await screen.findByText(/client digital signature is required/i),
    ).toBeInTheDocument();
    expect(onSubmitPickup).not.toHaveBeenCalled();
  });

  it('submits the assembled pickup with captured counts once a signature exists (Req 8.*)', async () => {
    const result: Stage1Result = {
      lotId: '44444444-4444-4444-8444-444444444444',
      clientId: CLIENT_ID,
      status: 'COLLECTED',
      version: 0,
      stage1At: '2026-06-30T08:00:00.000Z',
      grandTotal: 9,
      items: [],
      deduped: false,
    };
    let captured: PickupCaptured | undefined;
    const onSubmitPickup = vi.fn(async (c: PickupCaptured) => {
      captured = c;
      return result;
    });

    renderWithClient(
      <PickupCountFlow clientId={CLIENT_ID} itemColumns={columns} onSubmitPickup={onSubmitPickup} />,
    );

    const inputs = screen.getAllByRole('spinbutton');
    fireEvent.change(inputs[0], { target: { value: '6' } });
    fireEvent.change(inputs[1], { target: { value: '3' } });

    // Draw a stroke on the signature pad to capture a signature.
    const pad = screen.getByLabelText('signature pad');
    fireEvent.pointerDown(pad, { clientX: 1, clientY: 1 });
    fireEvent.pointerMove(pad, { clientX: 5, clientY: 5 });
    fireEvent.pointerUp(pad);

    fireEvent.click(screen.getByRole('button', { name: /submit pickup/i }));

    await waitFor(() => expect(onSubmitPickup).toHaveBeenCalledTimes(1));
    expect(captured?.clientId).toBe(CLIENT_ID);
    expect(captured?.signatureDataUrl).toBe('data:image/png;base64,AAAA');
    expect(captured?.gps).toEqual({ lat: 12.97, lng: 77.59 });
    expect(captured?.lines).toEqual([
      { itemTypeId: columns[0].itemTypeId, bagId: null, quantity: 6 },
      { itemTypeId: columns[1].itemTypeId, bagId: null, quantity: 3 },
    ]);
    expect(await screen.findByText(/pickup recorded/i)).toBeInTheDocument();
  });
});
