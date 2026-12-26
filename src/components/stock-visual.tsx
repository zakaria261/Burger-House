'use client';
import { useRef, useState, type ReactNode } from 'react';
import {
  Beef,
  Box,
  Camera,
  Carrot,
  CupSoda,
  IceCreamCone,
  Milk,
  Package,
  Sandwich,
  Snowflake,
  Soup,
  SprayCan,
  Wheat,
} from 'lucide-react';
import { STOCK_CATEGORIES } from '@/lib/model';
import { photoUrl, resizePhoto } from '@/lib/photo-client';

const CATEGORY_ICON: Record<string, typeof Box> = {
  Viandes: Beef,
  Pains: Sandwich,
  Fromages: Milk,
  'Légumes & fruits': Carrot,
  'Sauces & condiments': Soup,
  'Frites & surgelés': Snowflake,
  Boissons: CupSoda,
  Desserts: IceCreamCone,
  Emballages: Package,
  'Hygiène & entretien': SprayCan,
  Épicerie: Wheat,
  Autres: Box,
};
export function StockIcon({ category, size = 19 }: { category: string; size?: number }) {
  const Icon = CATEGORY_ICON[category] ?? Box;
  const tint = Math.max(0, (STOCK_CATEGORIES as readonly string[]).indexOf(category));
  return (
    <span className={`stock-icon tint-${tint}`} aria-hidden="true">
      <Icon size={size} strokeWidth={1.85} />
    </span>
  );
}
/** The product's picture when there is one, its category symbol otherwise. */
export function StockVisual({
  category,
  photoId,
  size = 19,
}: {
  category: string;
  photoId?: string | null;
  size?: number;
}) {
  const [broken, setBroken] = useState<string>();
  if (!photoId || broken === photoId) return <StockIcon category={category} size={size} />;
  return (
    <span className="stock-icon stock-photo" aria-hidden="true">
      <img
        src={photoUrl(photoId)}
        alt=""
        loading="lazy"
        decoding="async"
        onError={() => setBroken(photoId)}
      />
    </span>
  );
}
/** Opens the camera (or the photo library) and returns a picture ready to send. */
export function PhotoPicker({
  children,
  className = 'button button-soft',
  disabled,
  camera = false,
  onPhoto,
  onError,
}: {
  children?: ReactNode;
  className?: string;
  disabled?: boolean;
  /** Straight to the back camera, without the choice of a library picture. */
  camera?: boolean;
  onPhoto: (photo: string) => void | Promise<void>;
  onError: (message: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [working, setWorking] = useState(false);
  return (
    <>
      <button
        type="button"
        className={className}
        disabled={disabled || working}
        onClick={() => input.current?.click()}
      >
        {children ?? (
          <>
            <Camera size={17} /> Photo
          </>
        )}
      </button>
      <input
        ref={input}
        type="file"
        accept="image/*"
        capture={camera ? 'environment' : undefined}
        hidden
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          setWorking(true);
          try {
            await onPhoto(await resizePhoto(file));
          } catch (error) {
            onError(error instanceof Error ? error.message : 'Photo illisible.');
          } finally {
            setWorking(false);
          }
        }}
      />
    </>
  );
}
