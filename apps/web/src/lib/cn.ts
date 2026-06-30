import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Merge conditional class names and de-duplicate conflicting Tailwind utilities
 * (the standard shadcn/ui helper). `cn('px-2', cond && 'px-4')` resolves to the
 * last-wins Tailwind class.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
