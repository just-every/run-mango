import type { FirstRunContent } from '@runeditrun/rer/modules/first-run';
import manifest from '@/first-run.json' with { type: 'json' };

export const firstRunContent = (manifest as { content?: FirstRunContent }).content;
