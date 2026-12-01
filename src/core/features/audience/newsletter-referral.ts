import { z } from 'zod';

export const referralReference = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
