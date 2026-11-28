import { createSessionStore } from '@poc/core';

/** One session per app process; the platform adapter chooses web or native storage. */
export const session = createSessionStore();
