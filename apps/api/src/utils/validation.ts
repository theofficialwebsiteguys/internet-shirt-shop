import { z } from 'zod';

/** Shared request-field schemas. */
export const uuidField = z.uuid();
export const emailField = z.string().trim().toLowerCase().max(254).pipe(z.email());
export const slugField = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(120);
export const pageField = z.coerce.number().int().min(1).max(10_000).default(1);
export const pageSizeField = z.coerce.number().int().min(1).max(100).default(25);
