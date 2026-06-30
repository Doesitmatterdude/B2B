import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

/** Unmount any rendered components between tests to keep the DOM isolated. */
afterEach(() => {
  cleanup();
});
