/**
 * Jest configuration for @bls/api.
 *
 * Two projects:
 *   - `unit` : fast in-memory unit specs co-located in src/ and test/unit/.
 *   - `pbt`  : property-based tests (fast-check). The isolation properties run
 *              against an ephemeral PostgreSQL with role-aware RLS enabled, so
 *              the project gets a longer default timeout.
 *
 * Integration (supertest) tests use a separate config: test/jest-e2e.json.
 */

const tsJest = [
  'ts-jest',
  {
    tsconfig: {
      target: 'ES2021',
      module: 'commonjs',
      moduleResolution: 'node',
      esModuleInterop: true,
      experimentalDecorators: true,
      emitDecoratorMetadata: true,
      strict: false,
      skipLibCheck: true,
      resolveJsonModule: true,
    },
    isolatedModules: true,
  },
];

const moduleNameMapper = {
  '^@bls/shared$': '<rootDir>/../../packages/shared/src/index.ts',
  '^@bls/shared/(.*)$': '<rootDir>/../../packages/shared/src/$1',
};

/** @type {import('jest').Config} */
module.exports = {
  projects: [
    {
      displayName: 'unit',
      rootDir: '.',
      testEnvironment: 'node',
      testMatch: [
        '<rootDir>/src/**/*.spec.ts',
        '<rootDir>/test/unit/**/*.spec.ts',
      ],
      transform: { '^.+\\.ts$': tsJest },
      moduleNameMapper,
    },
    {
      displayName: 'pbt',
      rootDir: '.',
      testEnvironment: 'node',
      testMatch: ['<rootDir>/test/pbt/**/*.pbt-spec.ts'],
      transform: { '^.+\\.ts$': tsJest },
      moduleNameMapper,
    },
  ],
};
