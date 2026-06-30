import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { compressImage } from './photo';

export interface CapturedPhoto {
  blob: Blob;
  contentType: string;
  previewUrl: string;
}

export interface PhotoCaptureProps {
  /** Called with the compressed photo, or `null` when removed (Req 8.6). */
  onChange: (photo: CapturedPhoto | null) => void;
}

/**
 * Pickup photo capture (Req 8.6). Opens the device camera (`capture`
 * attribute), compresses the selected image to a bounded JPEG via
 * {@link compressImage}, and hands the compressed blob to the parent for upload
 * through the media queue. The pickup photo is OPTIONAL.
 */
export function PhotoCapture({ onChange }: PhotoCaptureProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    const blob = await compressImage(file);
    const url = URL.createObjectURL(blob);
    setPreviewUrl(url);
    onChange({ blob, contentType: 'image/jpeg', previewUrl: url });
  };

  const remove = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    if (inputRef.current) inputRef.current.value = '';
    onChange(null);
  };

  return (
    <div className="space-y-2">
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        capture="environment"
        aria-label="capture pickup photo"
        className="block text-sm"
        onChange={(e) => void handleFile(e.target.files?.[0])}
      />
      {previewUrl ? (
        <div className="flex items-center gap-3">
          <img
            src={previewUrl}
            alt="pickup preview"
            className="h-16 w-16 rounded-md object-cover"
          />
          <Button type="button" variant="outline" size="sm" onClick={remove}>
            Remove
          </Button>
        </div>
      ) : null}
    </div>
  );
}
