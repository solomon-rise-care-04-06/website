// Shared helpers for tests that need Postgres.
//
// describeDb works like describe, but skips the whole block when there's no
// test database, so `npx vitest run` still passes on a laptop without Postgres.
// (pytest equivalent: @pytest.mark.skipif(not DATABASE_URL_TEST, ...).)
import { describe } from 'vitest';

export const hasTestDb = Boolean(process.env.DATABASE_URL_TEST);
export const describeDb = describe.skipIf(!hasTestDb);
