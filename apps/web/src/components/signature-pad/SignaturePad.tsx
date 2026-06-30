import { useCallback, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';

export interface SignaturePadProps {
  /**
   * Called with a PNG data URL when a signature is drawn, or `null` when the pad
   * is cleared. The pickup flow uses this to gate submit (a client digital
   * signature is required — Req 8.4) and to upload the captured signature.
   */
  onChange: (dataUrl: string | null) => void;
  width?: number;
  height?: number;
}

/**
 * Canvas-based client digital signature capture (Req 8.4). Supports pointer
 * (touch/pen/mouse) drawing; "Clear" resets the pad and notifies the parent the
 * signature is gone. Emits a PNG data URL on each completed stroke so the flow
 * can upload it via the media queue.
 */
export function SignaturePad({
  onChange,
  width = 320,
  height = 160,
}: SignaturePadProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawing = useRef(false);
  const dirty = useRef(false);
  const [hasSignature, setHasSignature] = useState(false);

  const ctx = useCallback((): CanvasRenderingContext2D | null => {
    return canvasRef.current?.getContext('2d') ?? null;
  }, []);

  const pointFromEvent = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    return {
      x: e.clientX - (rect?.left ?? 0),
      y: e.clientY - (rect?.top ?? 0),
    };
  };

  const start = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = ctx();
    if (!c) return;
    drawing.current = true;
    const { x, y } = pointFromEvent(e);
    c.beginPath();
    c.moveTo(x, y);
  };

  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const c = ctx();
    if (!c) return;
    const { x, y } = pointFromEvent(e);
    c.lineWidth = 2;
    c.lineCap = 'round';
    c.strokeStyle = '#111827';
    c.lineTo(x, y);
    c.stroke();
    dirty.current = true;
  };

  const end = () => {
    if (!drawing.current) return;
    drawing.current = false;
    if (dirty.current && canvasRef.current) {
      setHasSignature(true);
      onChange(canvasRef.current.toDataURL('image/png'));
    }
  };

  const clear = () => {
    const c = ctx();
    if (c && canvasRef.current) {
      c.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
    }
    dirty.current = false;
    setHasSignature(false);
    onChange(null);
  };

  return (
    <div className="space-y-2">
      <canvas
        ref={canvasRef}
        width={width}
        height={height}
        role="img"
        aria-label="signature pad"
        className="touch-none rounded-md border border-input bg-white"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerLeave={end}
      />
      <div className="flex items-center gap-3">
        <Button type="button" variant="outline" size="sm" onClick={clear}>
          Clear
        </Button>
        <span className="text-xs text-muted-foreground">
          {hasSignature ? 'Signature captured' : 'Client signature required'}
        </span>
      </div>
    </div>
  );
}
