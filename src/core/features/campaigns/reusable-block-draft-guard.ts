import { authoredBody } from './authoring-content';
import { readEmailBlocks, type EditorBlock } from './email-blocks';
import { blockKey, ReusableBlockError } from './reusable-block-model';

type LinkedBlock = {position: number; block_json: string};

function reusablePositions(uses: LinkedBlock[], blocks: EditorBlock[]) {
  const keys = blocks.map(blockKey), occupied = new Set<number>();
  return uses.map(use => {
    const at = keys[use.position] === use.block_json && !occupied.has(use.position) ? use.position
      : keys.findIndex((key, index) => key === use.block_json && !occupied.has(index));
    if (at < 0) throw new ReusableBlockError('This email still links to a reusable block. Choose Keep independent copy before saving local changes, or update its reusable source.');
    occupied.add(at);
    return at;
  });
}

/** A stale editor or local override cannot silently replace linked source content. */
export function assertReusableDraft(uses: LinkedBlock[], body: string) {
  if (uses.length) reusablePositions(uses, readEmailBlocks(authoredBody(body)));
}

/** Only the original part of the saved letter can satisfy existing links.
 * A newly appended identical block cannot stand in for a deleted one. */
export function draftPlacementPositions(uses: (LinkedBlock & {id: string})[], body: string, position: number, source: string) {
  const saved = readEmailBlocks(authoredBody(body));
  // Canonicalization can change the number of preceding blocks or add
  // missing compliance content after the inserted block.
  if (saved.length && blockKey(saved[saved.length - 1]) === source) position = saved.length - 1;
  else if (!saved[position] || blockKey(saved[position]) !== source) {
    throw new ReusableBlockError('Check the email HTML. The new block must stay separate from the preceding content.');
  }
  const positions = uses.length ? reusablePositions(uses, saved.slice(0, position)) : [];
  const moves = uses.flatMap((use, i) => positions[i] === use.position ? [] : [{id: use.id, position: positions[i]}]);
  return {position, moves};
}
